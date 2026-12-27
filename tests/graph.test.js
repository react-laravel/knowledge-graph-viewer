import { describe, expect, it, vi } from 'vitest'
import cytoscape from 'cytoscape'
import { getMinimapNodeRadius, GraphManager } from '../src/graph.js'

describe('minimap node radius', () => {
  it('密集图中的普通节点应该明显缩小', () => {
    expect(getMinimapNodeRadius(100)).toBe(1.25)
    expect(getMinimapNodeRadius(60)).toBe(1.5)
    expect(getMinimapNodeRadius(30)).toBe(1.75)
  })

  it('少量节点保持可见且高亮节点更醒目', () => {
    expect(getMinimapNodeRadius(10)).toBe(2)
    expect(getMinimapNodeRadius(100, true)).toBe(2.15)
    expect(getMinimapNodeRadius(10, true)).toBe(2.5)
  })
})

describe('canvas visibility state', () => {
  it('统计和适应图谱按可见性类别读取，不依赖渲染器的样式可见缓存', () => {
    const cy = cytoscape({
      headless: true,
      styleEnabled: false,
      elements: [
        { data: { id: 'root' } },
        { data: { id: 'visible' } },
        { data: { id: 'hidden' } },
        { data: { id: 'shown-edge', source: 'root', target: 'visible' } },
        { data: { id: 'hidden-edge', source: 'root', target: 'hidden' } },
      ],
    })
    const graph = Object.create(GraphManager.prototype)
    graph.cy = cy
    graph._scheduleMinimapDraw = vi.fn()
    graph.applyVisibility(new Set(['root', 'visible']), new Set(['shown-edge']))

    // 无样式的渲染器仍把三个节点视为 visible；领域可见集合只有两个。
    expect(cy.nodes(':visible')).toHaveLength(3)
    expect(graph.getViewportState()).toMatchObject({ nodes: 2, edges: 1 })
    const fit = vi.spyOn(graph, 'fitToVisibleNodes').mockImplementation(() => {})
    graph.fitVisibleGraph()
    expect(fit).toHaveBeenCalledExactlyOnceWith(new Set(['root', 'visible']))
    cy.destroy()
  })

  it('点击空白画布命中检测应忽略 .kg-hidden 隐藏节点', () => {
    const cy = cytoscape({
      headless: true,
      styleEnabled: false,
      elements: [
        { data: { id: 'hidden-node', label: '隐藏节点' }, position: { x: 100, y: 100 } },
        { data: { id: 'visible-node', label: '可见节点' }, position: { x: 100, y: 100 } },
      ],
    })
    const graph = Object.create(GraphManager.prototype)
    graph.cy = cy
    const hidden = cy.getElementById('hidden-node')
    const visible = cy.getElementById('visible-node')
    hidden.addClass('kg-hidden')

    const box = hidden.renderedBoundingBox({ includeLabels: true, includeOverlays: false })
    const center = { x: (box.x1 + box.x2) / 2, y: (box.y1 + box.y2) / 2 }

    expect(graph._topLeafNodeAt(center)?.id()).toBe('visible-node')

    visible.addClass('kg-hidden')
    expect(graph._topLeafNodeAt(center)).toBeNull()
    cy.destroy()
  })
})

describe('graph sync', () => {
  it('连续同步时不应因样式尚未计算而中断，导致画布被清空', () => {
    const cy = cytoscape({
      headless: true,
      styleEnabled: true,
      style: [
        { selector: 'node', style: { width: 'label', height: 'label', label: 'data(label)' } },
        { selector: 'edge', style: { 'curve-style': 'bezier' } },
      ],
    })
    const manager = Object.create(GraphManager.prototype)
    Object.assign(manager, { cy, _applyNodeDragMode: vi.fn() })
    const elements = () => [
      { data: { id: 'a', label: 'A' } },
      { data: { id: 'b', label: 'B' } },
      { data: { id: 'e1', source: 'a', target: 'b' } },
      { data: { id: 'e2', source: 'a', target: 'b' } },
    ]

    manager.sync(elements())
    expect(() => manager.sync(elements())).not.toThrow()
    expect(cy.elements()).toHaveLength(4)
    cy.destroy()
  })
})
