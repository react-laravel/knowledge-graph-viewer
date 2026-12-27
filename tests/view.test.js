import { describe, it, expect } from 'vitest'
import { inferRelationCategory, enrichEdge, defaultActiveCategories } from '../src/view/relationCategories.js'
import {
  computeBackboneEdgeIds,
  computeVisibility,
  makeAggregateId,
  isTagCollapsed,
  getAggregatableTags,
} from '../src/view/viewController.js'
import { createDefaultViewState } from '../src/view/viewState.js'
import { ViewManager } from '../src/view/viewManager.js'
import { defaultGraph } from '../src/data/defaultGraph.js'
import { applyTimelineFilter } from '../src/view/chapterUtils.js'
import { getLabelUrl, getNodeUrl } from '../src/view/linkUtils.js'
import { buildSearchResults } from '../src/view/searchPanel.js'

describe('getLabelUrl', () => {
  it('识别整段为 http(s) 链接的节点名称', () => {
    expect(getLabelUrl('https://github.com/xxnuo/VibeGo')).toBe('https://github.com/xxnuo/VibeGo')
    expect(getLabelUrl('  http://example.com/a?b=1 ')).toBe('http://example.com/a?b=1')
  })

  it('普通文本、混合文本与不安全协议不作为链接', () => {
    for (const label of ['Xpath', 'example.com', '见 https://example.com', 'https://a.com 说明', 'javascript:alert(1)', 'https://', '', null]) {
      expect(getLabelUrl(label)).toBeNull()
    }
  })
})

describe('relationCategories', () => {
  it('按关键词推断亲属', () => {
    expect(inferRelationCategory('父子')).toBe('family')
    expect(inferRelationCategory('母女')).toBe('family')
  })

  it('显式 category 优先', () => {
    expect(inferRelationCategory('任意', 'romance')).toBe('romance')
  })

  it('enrichEdge 写入 category', () => {
    const e = enrichEdge({ id: 'e1', source: 'a', target: 'b', type: '夫妻' })
    expect(e.category).toBe('spouse')
  })
})

describe('viewController', () => {
  const nodes = [
    { id: 'a', label: 'A', important: 'yes' },
    { id: 'b', label: 'B' },
    { id: 'c', label: 'C' },
    { id: 'org', label: 'Org', group: 'org' },
  ]
  const edges = [
    { id: 'e1', source: 'a', target: 'b', type: '链接' },
    { id: 'e2', source: 'b', target: 'c', type: '关联' },
  ]

  it('中心模式只显示 N 跳', () => {
    const state = createDefaultViewState({
      viewMode: 'focus',
      focusNodeId: 'a',
      focusDepth: 1,
      activeCategories: defaultActiveCategories(),
    })
    const { visibleNodeIds } = computeVisibility({ nodes, edges }, state)
    expect(visibleNodeIds.has('a')).toBe(true)
    expect(visibleNodeIds.has('b')).toBe(true)
    expect(visibleNodeIds.has('c')).toBe(false)
  })

  it('层级边不受关系分类筛选影响', () => {
    const hierarchyEdges = [
      { id: 'h1', source: 'a', target: 'b', type: '子节点', hierarchy: true },
    ]
    const state = createDefaultViewState({
      viewMode: 'focus',
      focusNodeId: 'a',
      focusDepth: 1,
      activeCategories: [],
    })

    const { visibleNodeIds, visibleEdgeIds } = computeVisibility(
      { nodes, edges: hierarchyEdges },
      state
    )

    expect(visibleNodeIds.has('b')).toBe(true)
    expect(visibleEdgeIds.has('h1')).toBe(true)
  })

  it('高密度关系图只保留稳定的最短路骨架常显', () => {
    const denseEdges = [
      { id: 'ab', source: 'a', target: 'b', type: '关系' },
      { id: 'ac', source: 'a', target: 'c', type: '关系' },
      { id: 'bc', source: 'b', target: 'c', type: '关系' },
      { id: 'cd', source: 'c', target: 'd', type: '关系' },
      { id: 'bd', source: 'b', target: 'd', type: '关系' },
    ]

    const result = computeBackboneEdgeIds(denseEdges, new Set(['a', 'b', 'c', 'd']), ['a'])

    expect([...result]).toEqual(['ab', 'ac', 'bd'])
    expect(result.size).toBe(3)
  })

  it('中心展开保留所有可见关系数据，同时标记降噪骨架', () => {
    const triangleNodes = [
      { id: 'a', label: 'A' },
      { id: 'b', label: 'B' },
      { id: 'c', label: 'C' },
    ]
    const triangleEdges = [
      { id: 'ab', source: 'a', target: 'b', type: '关系' },
      { id: 'ac', source: 'a', target: 'c', type: '关系' },
      { id: 'bc', source: 'b', target: 'c', type: '关系' },
    ]
    const state = createDefaultViewState({
      viewMode: 'focus',
      focusNodeId: 'a',
      focusDepth: 2,
      activeCategories: defaultActiveCategories(),
    })

    const result = computeVisibility({ nodes: triangleNodes, edges: triangleEdges }, state)

    expect(result.visibleEdgeIds).toEqual(new Set(['ab', 'ac', 'bc']))
    expect(result.emphasizedEdgeIds).toEqual(new Set(['ab', 'ac']))
  })

  it('思维导图层级关系始终属于降噪骨架', () => {
    const hierarchyEdges = [
      { id: 'ab', source: 'a', target: 'b', type: '子节点', hierarchy: true },
      { id: 'bc', source: 'b', target: 'c', type: '子节点', hierarchy: true },
      { id: 'ac', source: 'a', target: 'c', type: '子节点', hierarchy: true },
    ]

    const result = computeBackboneEdgeIds(hierarchyEdges, new Set(['a', 'b', 'c']), ['a'])

    expect(result).toEqual(new Set(['ab', 'ac', 'bc']))
  })

  it('高密度视图可限制常显关系数量但不会删除关系', () => {
    const denseEdges = Array.from({ length: 60 }, (_, index) => ({
      id: `e${index}`,
      source: `n${index}`,
      target: `n${index + 1}`,
      type: '关系',
    }))
    const visibleNodeIds = new Set(Array.from({ length: 61 }, (_, index) => `n${index}`))

    const result = computeBackboneEdgeIds(
      denseEdges,
      visibleNodeIds,
      ['n0'],
      { maxRelationEdges: 36 }
    )

    expect(result.size).toBe(36)
    expect(denseEdges).toHaveLength(60)
  })

  it('聚合节点 ID 可解析', () => {
    const id = makeAggregateId('org', '侍女')
    expect(id).toContain('侍女')
  })

  it('_root::标签 全局折叠匹配各组织下同名标签', () => {
    expect(isTagCollapsed(['_root::侍女'], '荣国府', '侍女')).toBe(true)
    expect(isTagCollapsed(['荣国府::侍女'], '荣国府', '侍女')).toBe(true)
    expect(isTagCollapsed(['荣国府::侍女'], '林家', '侍女')).toBe(false)
  })

  it('全局侍女折叠后各府人数之和正确', () => {
    const state = createDefaultViewState({
      viewMode: 'full',
      collapsedAggregateKeys: ['_root::侍女'],
      activeCategories: defaultActiveCategories(),
    })
    const { aggregateNodes } = computeVisibility(defaultGraph, state)
    const maidAggs = aggregateNodes.filter((a) => a.label.startsWith('侍女'))
    const total = maidAggs.reduce((sum, a) => sum + a.memberIds.length, 0)
    expect(total).toBe(20)
    expect(maidAggs.some((a) => a.label === '侍女（14）')).toBe(true)
  })

  it('聚合折叠后侧栏仍列出可操作的标签', () => {
    const state = createDefaultViewState({
      viewMode: 'focus',
      focusNodeId: '贾宝玉',
      focusDepth: 1,
      collapsedAggregateKeys: ['_root::侍女'],
      activeCategories: defaultActiveCategories(),
    })
    const tags = getAggregatableTags(defaultGraph, state)
    const maid = tags.find((t) => t.tag === '侍女')
    expect(maid).toBeTruthy()
    expect(maid.count).toBeGreaterThanOrEqual(2)
    expect(maid.collapsed).toBe(true)
  })

  it('时间轴第 1 回仅显示已出场人物', () => {
    const state = createDefaultViewState({
      viewMode: 'full',
      timelineEnabled: true,
      timelineMax: 1,
      activeCategories: defaultActiveCategories(),
    })
    const { visibleNodeIds } = computeVisibility(defaultGraph, state)
    expect(visibleNodeIds.has('贾宝玉')).toBe(false)
    expect(visibleNodeIds.has('林黛玉')).toBe(false)
    expect(visibleNodeIds.has('甄士隐')).toBe(true)
    expect(visibleNodeIds.has('贾雨村')).toBe(true)
    expect(visibleNodeIds.has('香菱')).toBe(true)
  })

  it('时间轴第 2 回中心模式仍遵守跳数', () => {
    const state = createDefaultViewState({
      viewMode: 'focus',
      focusNodeId: '林黛玉',
      focusDepth: 1,
      timelineEnabled: true,
      timelineMax: 2,
      activeCategories: defaultActiveCategories(),
    })
    const { visibleNodeIds } = computeVisibility(defaultGraph, state)
    expect(visibleNodeIds.has('林黛玉')).toBe(true)
    expect(visibleNodeIds.has('林如海')).toBe(true)
    expect(visibleNodeIds.has('甄士隐')).toBe(false)
  })

  it('章节过滤下跳数仍生效', () => {
    const state = createDefaultViewState({
      viewMode: 'focus',
      focusNodeId: '甄士隐',
      focusDepth: 1,
      timelineEnabled: true,
      timelineMax: 1,
      activeCategories: defaultActiveCategories(),
    })
    const { visibleNodeIds } = computeVisibility(defaultGraph, state)
    expect(visibleNodeIds.has('甄士隐')).toBe(true)
    expect(visibleNodeIds.has('贾雨村')).toBe(true)
    expect(visibleNodeIds.has('贾宝玉')).toBe(false)
  })

  it('第 1 回默认显示贾雨村与甄士隐的社交关系', () => {
    const state = createDefaultViewState({
      viewMode: 'focus',
      focusNodeId: '甄士隐',
      focusDepth: 1,
      timelineEnabled: true,
      timelineMax: 1,
      activeCategories: defaultActiveCategories(),
    })
    const { visibleEdgeIds } = computeVisibility(defaultGraph, state)
    expect(visibleEdgeIds.has('e86')).toBe(true)
  })

  it('无 chapter 的节点在时间轴开启时不显示', () => {
    const nodes = [
      { id: 'a', label: 'A', chapter: 1 },
      { id: 'b', label: 'B' },
    ]
    const edges = [{ id: 'e1', source: 'a', target: 'b', type: '链接' }]
    const { allowedNodes } = applyTimelineFilter(nodes, edges, 1, true)
    expect(allowedNodes.has('a')).toBe(true)
    expect(allowedNodes.has('b')).toBe(false)
  })

  it('存在循环 parent 引用时 computeVisibility 应安全结束不死循环', () => {
    const cyclicNodes = [
      { id: 'org1', label: '组织1', group: 'org', parent: 'org2' },
      { id: 'org2', label: '组织2', group: 'org', parent: 'org1' },
      { id: 'member', label: '成员', parent: 'org1' },
    ]
    const state = createDefaultViewState({
      viewMode: 'full',
      collapsedOrgIds: ['org1'],
      activeCategories: defaultActiveCategories(),
    })

    const result = computeVisibility({ nodes: cyclicNodes, edges: [] }, state)
    expect(result.visibleNodeIds.has('org1')).toBe(true)
    expect(result.visibleNodeIds.has('member')).toBe(false)
  })
})

describe('ViewManager 视图模式', () => {
  it('重置思维导图时默认显示全部节点', () => {
    const store = {
      getCurrentGraphId: () => 'mindmap',
      getMindMapRootId: () => 'root',
      pickDefaultFocusNodeId: () => 'root',
    }
    const manager = new ViewManager(store, null)

    manager.resetForGraph('mindmap')

    expect(manager.getState().viewMode).toBe('full')
    expect(manager.getState().focusNodeId).toBe('root')
  })

  it('重置普通关系图时仍使用中心展开', () => {
    const store = {
      getCurrentGraphId: () => 'network',
      getMindMapRootId: () => null,
      pickDefaultFocusNodeId: () => 'a',
    }
    const manager = new ViewManager(store, null)

    manager.resetForGraph('network')

    expect(manager.getState().viewMode).toBe('focus')
    expect(manager.getState().focusNodeId).toBe('a')
  })

  it('思维导图即时布局后按可见节点重新适配画布', () => {
    const data = {
      mode: 'mindmap',
      rootNodeId: 'root',
      nodes: [{ id: 'root', label: '中心', isRoot: true }],
      edges: [],
    }
    const structure = { rootId: 'root', parentById: {}, childrenById: { root: [] } }
    const calls = []
    const store = {
      getCurrentGraphId: () => 'mindmap',
      exportData: () => ({ dataMap: { mindmap: data } }),
      pickDefaultFocusNodeId: () => 'root',
      getMindMapStructure: () => structure,
      toCytoscapeElements: () => [],
    }
    const graph = {
      sync: (_elements, options) => calls.push(['sync', options]),
      applyVisibility: (nodeIds) => calls.push(['visibility', nodeIds]),
      setEdgeDisplayMode: () => {},
      setShowEdgeLabels: () => {},
      fitToVisibleNodes: (nodeIds) => calls.push(['fit', nodeIds]),
    }
    const manager = new ViewManager(store, graph)
    manager.state = createDefaultViewState({ viewMode: 'full', focusNodeId: 'root' })

    manager.applyView({ layout: true })

    expect(calls[0]).toEqual(['sync', { layout: true, applyVisibility: false }])
    expect(calls.some(([name]) => name === 'fit')).toBe(true)
    expect(calls.findIndex(([name]) => name === 'fit'))
      .toBeGreaterThan(calls.findIndex(([name]) => name === 'visibility'))
  })

  it('点击节点更新焦点时不应从显示全部切换到中心展开', () => {
    const manager = new ViewManager(null, null)
    manager.state = createDefaultViewState({ viewMode: 'full', focusNodeId: 'a' })
    manager.applyView = () => {}

    manager.setFocusNode('b')

    expect(manager.getState().viewMode).toBe('full')
    expect(manager.getState().focusNodeId).toBe('b')
  })

  it('累加展开节点时不应从中心展开切换到渐进展开', () => {
    const manager = new ViewManager(null, null)
    manager.state = createDefaultViewState({ viewMode: 'focus', focusNodeId: 'a' })
    manager.applyView = () => {}

    manager.expandFromNode('b')

    expect(manager.getState().viewMode).toBe('focus')
    expect(manager.getState().expandedNodeIds).toContain('b')
  })

  it('中心展开模式创建二级节点时只展开父分支', () => {
    const data = {
      nodes: [
        { id: 'root', label: '技术', isRoot: true },
        { id: 'ai', label: 'AI' },
        { id: 'child', label: '新节点' },
      ],
      edges: [
        { id: 'e1', source: 'root', target: 'ai', type: '子节点', hierarchy: true },
        { id: 'e2', source: 'ai', target: 'child', type: '子节点', hierarchy: true },
      ],
    }
    const store = {
      getCurrentGraphId: () => 'mindmap',
      exportData: () => ({ dataMap: { mindmap: data } }),
    }
    const manager = new ViewManager(store, null)
    manager.state = createDefaultViewState({
      viewMode: 'focus',
      focusNodeId: 'root',
      focusDepth: 1,
    })
    let applyCount = 0
    manager.applyView = () => { applyCount += 1 }

    expect(computeVisibility(data, manager.getState()).visibleNodeIds.has('child')).toBe(false)
    expect(manager.revealCreatedNode('child', 'ai')).toBe(true)

    const state = manager.getState()
    expect(state.viewMode).toBe('focus')
    expect(state.focusNodeId).toBe('root')
    expect(state.focusDepth).toBe(1)
    expect(state.expandedNodeIds).toContain('ai')
    expect(computeVisibility(data, state).visibleNodeIds.has('child')).toBe(true)
    expect(applyCount).toBe(1)
  })
})

describe('buildSearchResults', () => {
  const graph = {
    nodes: [
      { id: '1', label: '小红楼', parent: '3' },
      { id: '2', label: '红楼梦' },
      { id: '3', label: '书' },
      { id: '4', label: '红楼草稿', draft: true },
    ],
    edges: [
      { id: 'e1', source: '1', target: '2', type: '红楼同人' },
      { id: 'e2', source: '3', target: '1', type: '子节点', hierarchy: true },
    ],
  }

  it('节点在前且开头匹配优先，关系显示两端名称，忽略草稿', () => {
    const { items, total } = buildSearchResults(' 红楼 ', graph)
    expect(items.map((item) => item.id)).toEqual(['2', '1', 'e1'])
    expect(items[1].hint).toBe('书')
    expect(items[2]).toMatchObject({ kind: 'edge', label: '小红楼 → 红楼梦', hint: '红楼同人' })
    expect(total).toBe(3)
  })

  it('限制数量但保留总数，空查询和层级关系不返回结果', () => {
    expect(buildSearchResults('红楼', graph, 1)).toMatchObject({ items: [{ id: '2' }], total: 3 })
    expect(buildSearchResults('  ', graph).total).toBe(0)
    expect(buildSearchResults('子节点', graph).total).toBe(0)
  })
})

describe('getNodeUrl', () => {
  it('名称中的链接优先，其次是第一个有效的详情链接', () => {
    expect(getNodeUrl({ label: 'https://a.com/', links: [{ url: 'https://b.com/' }] })).toBe('https://a.com/')
    expect(getNodeUrl({ label: 'A', links: [{ url: 'javascript:alert(1)' }, { url: 'https://b.com/' }] })).toBe('https://b.com/')
    expect(getNodeUrl({ label: 'A' })).toBeNull()
  })
})
