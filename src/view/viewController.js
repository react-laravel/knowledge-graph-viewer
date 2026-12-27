import { enrichEdge } from './relationCategories.js'
import {
  applyTimelineFilter,
  getTimelineRange,
  resolveFocusInTimeline,
} from './chapterUtils.js'

const AGG_PREFIX = '__agg__'
const DENSE_EDGE_BUDGET = 36

function isHierarchyEdge(edge) {
  return edge?.hierarchy === true || edge?.hierarchy === 'yes' || edge?.type === '子节点'
}

/** 聚合节点 ID */
export function makeAggregateId(parentId, tag) {
  return `${AGG_PREFIX}${parentId}::${tag}`
}

export function isAggregateId(id) {
  return String(id).startsWith(AGG_PREFIX)
}

export function parseAggregateId(id) {
  const body = String(id).slice(AGG_PREFIX.length)
  const [parentId, tag] = body.split('::')
  return { parentId, tag }
}

/**
 * 计算当前应显示的节点/边，以及需要注入的聚合节点
 * @returns {{ visibleNodeIds: Set<string>, visibleEdgeIds: Set<string>, emphasizedEdgeIds: Set<string>, aggregateNodes: Array, hiddenByAggregate: Set<string> }}
 */
export function computeVisibility({ nodes, edges }, viewState) {
  const enrichedEdges = edges.map(enrichEdge)
  const nodeById = Object.fromEntries(nodes.map((n) => [n.id, n]))

  const activeCats = new Set(viewState.activeCategories ?? [])
  // 层级边是思维导图的结构骨架，不是可筛选的业务关系。
  // 即使用户关闭了“其他”等关系分类，子节点仍应可见。
  let filteredEdges = enrichedEdges.filter(
    (e) => isHierarchyEdge(e) || activeCats.has(e.category)
  )

  const timelineOn = viewState.timelineEnabled && viewState.timelineMax != null
  const { allowedNodes: timelineNodes, edges: timelineEdges } = applyTimelineFilter(
    nodes,
    filteredEdges,
    viewState.timelineMax,
    timelineOn
  )
  filteredEdges = timelineEdges

  const adj = buildAdjacency(filteredEdges)

  let visibleNodeIds
  const focusId = timelineOn
    ? resolveFocusInTimeline(nodes, viewState.focusNodeId, timelineNodes)
    : resolveFocusNodeId(nodes, viewState.focusNodeId)

  // 显示全部：章节过滤只限制出场范围；中心/渐进模式始终按 N 跳展开（章节先收窄可选节点与边）
  if (viewState.viewMode === 'full') {
    visibleNodeIds = timelineOn
      ? new Set([...timelineNodes])
      : new Set(nodes.map((n) => n.id))
  } else {
    if (!focusId) {
      visibleNodeIds = new Set()
    } else {
      const depth = Math.max(viewState.focusDepth, 1)
      const seeds = new Set(
        [focusId, ...(viewState.expandedNodeIds ?? [])].filter((id) =>
          !timelineOn || timelineNodes.has(id)
        )
      )
      visibleNodeIds = bfsMultiSeed(seeds, depth, adj)
      if (timelineOn) {
        for (const id of [...visibleNodeIds]) {
          if (!timelineNodes.has(id)) visibleNodeIds.delete(id)
        }
      }
    }
  }

  // 折叠的组织节点：隐藏其子孙（保留组织节点自身）
  const collapsedOrgs = new Set(viewState.collapsedOrgIds ?? [])
  for (const orgId of collapsedOrgs) {
    hideDescendants(orgId, nodes, visibleNodeIds)
  }

  const preAggregateVisibleNodeIds = new Set(visibleNodeIds)

  // 标签聚合
  const { aggregateNodes, hiddenByAggregate } = buildAggregates(nodes, viewState, visibleNodeIds)
  for (const id of hiddenByAggregate) visibleNodeIds.delete(id)
  for (const agg of aggregateNodes) visibleNodeIds.add(agg.id)

  // compound 父链（时间轴下不拉入尚未出场的组织）
  for (const id of [...visibleNodeIds]) {
    const visited = new Set([id])
    let pid = nodeById[id]?.parent
    while (pid && nodeById[pid] && !visited.has(pid)) {
      visited.add(pid)
      if (!timelineOn || timelineNodes.has(pid)) visibleNodeIds.add(pid)
      pid = nodeById[pid].parent
    }
  }

  const visibleEdgeIds = new Set()
  for (const e of filteredEdges) {
    if (visibleNodeIds.has(e.source) && visibleNodeIds.has(e.target)) {
      if (!hiddenByAggregate.has(e.source) && !hiddenByAggregate.has(e.target)) {
        visibleEdgeIds.add(e.id)
      }
    }
  }

  const visibleEdges = filteredEdges.filter((edge) => visibleEdgeIds.has(edge.id))
  const isDenseView = viewState.viewMode === 'full'
    || viewState.focusDepth >= 3
    || visibleNodeIds.size > 40
  const emphasizedEdgeIds = computeBackboneEdgeIds(
    visibleEdges,
    visibleNodeIds,
    [focusId, ...(viewState.expandedNodeIds ?? [])],
    { maxRelationEdges: isDenseView ? DENSE_EDGE_BUDGET : Infinity }
  )

  return {
    visibleNodeIds,
    visibleEdgeIds,
    emphasizedEdgeIds,
    aggregateNodes,
    hiddenByAggregate,
    preAggregateVisibleNodeIds,
  }
}

/**
 * 为高密度关系图提取稳定的最短路骨架。每个节点只保留一条发现边常显，
 * 其余交叉关系仍在图中，由“全部关系”或节点上下文临时显示。
 */
export function computeBackboneEdgeIds(
  edges,
  visibleNodeIds,
  seedNodeIds = [],
  { maxRelationEdges = Infinity } = {}
) {
  const allowed = visibleNodeIds instanceof Set ? visibleNodeIds : new Set(visibleNodeIds ?? [])
  const candidates = (edges ?? []).filter(
    (edge) => allowed.has(edge.source) && allowed.has(edge.target)
  )
  const adjacency = new Map([...allowed].map((id) => [id, []]))

  for (const edge of candidates) {
    adjacency.get(edge.source)?.push({ edge, otherId: edge.target })
    adjacency.get(edge.target)?.push({ edge, otherId: edge.source })
  }

  const compareLinks = (a, b) => {
    const hierarchyDiff = Number(isHierarchyEdge(b.edge)) - Number(isHierarchyEdge(a.edge))
    if (hierarchyDiff) return hierarchyDiff
    const nodeDiff = String(a.otherId).localeCompare(String(b.otherId), 'zh-CN')
    return nodeDiff || String(a.edge.id).localeCompare(String(b.edge.id), 'zh-CN')
  }
  adjacency.forEach((links) => links.sort(compareLinks))

  const roots = [
    ...new Set((seedNodeIds ?? []).filter((id) => allowed.has(id))),
    ...[...allowed].sort((a, b) => String(a).localeCompare(String(b), 'zh-CN')),
  ]
  const visited = new Set()
  const backbone = new Set()
  let relationEdgeCount = 0

  for (const rootId of roots) {
    if (visited.has(rootId)) continue
    visited.add(rootId)
    const queue = [rootId]
    for (let index = 0; index < queue.length; index += 1) {
      const nodeId = queue[index]
      for (const { edge, otherId } of adjacency.get(nodeId) ?? []) {
        if (visited.has(otherId)) continue
        visited.add(otherId)
        if (isHierarchyEdge(edge) || relationEdgeCount < maxRelationEdges) {
          backbone.add(edge.id)
          if (!isHierarchyEdge(edge)) relationEdgeCount += 1
        }
        queue.push(otherId)
      }
    }
  }

  // 思维导图的父子骨架始终常显，即使导入的数据里存在额外层级边。
  for (const edge of candidates) {
    if (isHierarchyEdge(edge)) backbone.add(edge.id)
  }

  return backbone
}

/** 侧栏聚合按钮：按聚合前可见节点统计同标签人数（≥2 才可折叠） */
export function getAggregatableTags({ nodes, edges }, viewState) {
  const { preAggregateVisibleNodeIds } = computeVisibility({ nodes, edges: edges ?? [] }, viewState)
  const collapsed = new Set(viewState.collapsedAggregateKeys ?? [])
  const tags = new Map()

  for (const n of nodes ?? []) {
    if (!preAggregateVisibleNodeIds.has(n.id) || n.group === 'org') continue
    const list = normalizeTags(n)
    for (const t of list) {
      tags.set(t, (tags.get(t) ?? 0) + 1)
    }
  }

  return [...tags.entries()]
    .filter(([, count]) => count >= 2)
    .map(([tag, count]) => ({
      tag,
      count,
      collapsed: collapsed.has(`_root::${tag}`),
    }))
    .sort((a, b) => a.tag.localeCompare(b.tag, 'zh-CN'))
}

function buildAdjacency(edges) {
  const adj = new Map()
  const add = (a, b) => {
    if (!adj.has(a)) adj.set(a, new Set())
    adj.get(a).add(b)
  }
  for (const e of edges) {
    add(e.source, e.target)
    add(e.target, e.source)
  }
  return adj
}

function bfsMultiSeed(seeds, depth, adj) {
  const visible = new Set()
  const queue = []
  for (const s of seeds) {
    if (!s) continue
    queue.push({ id: s, d: 0 })
  }
  while (queue.length) {
    const { id, d } = queue.shift()
    if (!id || visible.has(id)) continue
    visible.add(id)
    if (d >= depth) continue
    for (const nb of adj.get(id) ?? []) {
      if (!visible.has(nb)) queue.push({ id: nb, d: d + 1 })
    }
  }
  return visible
}

function hideDescendants(orgId, nodes, visibleSet, visited = new Set([orgId])) {
  const children = nodes.filter((n) => n.parent === orgId)
  for (const c of children) {
    if (visited.has(c.id)) continue
    visited.add(c.id)
    visibleSet.delete(c.id)
    if (c.group === 'org') hideDescendants(c.id, nodes, visibleSet, visited)
    else hideDescendantsByParent(c.id, nodes, visibleSet, visited)
  }
}

function hideDescendantsByParent(parentId, nodes, visibleSet, visited = new Set([parentId])) {
  for (const n of nodes) {
    if (n.parent === parentId && !visited.has(n.id)) {
      visited.add(n.id)
      visibleSet.delete(n.id)
      hideDescendantsByParent(n.id, nodes, visibleSet, visited)
    }
  }
}

function normalizeTags(node) {
  if (Array.isArray(node.tags) && node.tags.length) return node.tags.filter(Boolean)
  if (node.tag) return [node.tag]
  if (node.role) return [node.role]
  return []
}

/** 侧栏用 _root::标签 表示全局折叠，需匹配各组织下的同名标签 */
export function isTagCollapsed(collapsedKeys, parentId, tag) {
  const set = collapsedKeys instanceof Set ? collapsedKeys : new Set(collapsedKeys ?? [])
  const pid = parentId || '_root'
  return set.has(`${pid}::${tag}`) || set.has(`_root::${tag}`)
}

function buildAggregates(nodes, viewState, visibleNodeIds) {
  const collapsedKeys = new Set(viewState.collapsedAggregateKeys ?? [])
  const hiddenByAggregate = new Set()
  const aggregateNodes = []

  const groups = new Map()
  for (const n of nodes) {
    if (!visibleNodeIds.has(n.id) || n.group === 'org') continue
    const tags = normalizeTags(n)
    if (!tags.length) continue
    const parentId = n.parent || '_root'
    for (const tag of tags) {
      const key = `${parentId}::${tag}`
      if (!isTagCollapsed(collapsedKeys, parentId, tag)) continue
      if (!groups.has(key)) groups.set(key, { parentId, tag, members: [] })
      groups.get(key).members.push(n)
    }
  }

  for (const [key, { parentId, tag, members }] of groups) {
    if (members.length < 2) continue
    for (const m of members) hiddenByAggregate.add(m.id)
    aggregateNodes.push({
      id: makeAggregateId(parentId === '_root' ? '' : parentId, tag),
      label: `${tag}（${members.length}）`,
      group: 'aggregate',
      parent: parentId === '_root' ? '' : parentId,
      aggregateKey: key,
      memberIds: members.map((m) => m.id),
      important: '',
      gender: '',
    })
  }

  return { aggregateNodes, hiddenByAggregate }
}

/** 自动选择焦点：important > 最高度数 > 第一个非 org */
export function resolveFocusNodeId(nodes, preferred) {
  if (preferred && nodes.some((n) => n.id === preferred)) return preferred
  const persons = nodes.filter((n) => n.group !== 'org' && n.group !== 'aggregate')
  const important = persons.find((n) => n.important === 'yes' || n.important === true)
  if (important) return important.id
  if (persons.length) {
    const degrees = new Map()
    // degree computed externally if needed; fallback first
    return persons[0].id
  }
  return nodes[0]?.id ?? null
}

export { getTimelineRange } from './chapterUtils.js'
