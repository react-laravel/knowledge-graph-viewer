import { initStore } from '../store.js'
import { GraphManager } from '../graph.js'
import { SidebarPanel } from '../ui.js'
import { InlineEditor } from '../editor.js'
import { ViewManager } from '../view/viewManager.js'
import { DetailPanel } from '../view/detailPanel.js'
import { getTheme } from '../theme.js'
import { initAuthUi, requireSso } from '../auth.js'
import { GraphSyncService } from './GraphSyncService.js'

const initialTheme = getTheme()

export class KnowledgeGraphApplication {
  constructor() {
    this.store = initStore()
    this.syncService = new GraphSyncService(this.store, {
      onCatalogChange: () => this._updateGraphSelector(),
    })
  }

  async init() {
    const user = await requireSso()
    if (!user) return
    initAuthUi(user)
    this.syncService.setUser(user.id)

    const cyContainer = document.getElementById('cy')
    this.graph = new GraphManager(cyContainer, {
      onSelect: (selection) => this.ui?.onSelect(selection),
      onPreviewSelect: (selection) => this.ui?.onPreviewSelect(selection),
      onActivate: (selection) => this.ui?.onActivate(selection),
      themeMode: initialTheme,
    })
    window.cy = this.graph.cy

    this.viewManager = new ViewManager(this.store, this.graph)
    this.detailPanel = new DetailPanel(
      document.getElementById('detail-content'),
      this.viewManager,
      (nodeId) => window.kgStore?.selectAndFocus(nodeId)
    )
    this.detailPanel.renderEmpty()

    this.editor = new InlineEditor(this.store, this.graph)
    this.editor.onNodeCreated = (nodeId, parentId) => {
      this.viewManager.revealCreatedNode(nodeId, parentId)
    }

    this.ui = new SidebarPanel(this.store, this.graph, this.editor, this.viewManager, this.detailPanel)

    this._subscribeToStore()

    this._initSyncEvents()

    try {
      const copyNames = await this.syncService.loadGraphs()
      if (copyNames.length) {
        SidebarPanel.showToast(`图谱已在别处修改或删除，本机修改另存为「${copyNames.join('」「')}」`)
      }
    } catch {
      // API 不可用，继续使用 localStorage
    }
    this.viewManager.init()
    this.ui._syncViewControls()
    this.ui.syncInitialSelection()

    this._initGraphSelector()
    this._updateGraphSelector()
  }

  _initSyncEvents() {
    window.addEventListener('pagehide', () => this.syncService.flush())
    window.addEventListener('online', () => this.syncService.retryNow())
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) this.syncService.flush()
      else if (this.syncService.getStatus() === 'unsynced') this.syncService.retryNow()
    })
  }

  _subscribeToStore() {
    this._viewGraphId = this.store.getCurrentGraphId()
    this.viewManager.loadForGraph(this._viewGraphId)

    return this.store.subscribe((snapshot, change = {}) => {
      const graphId = snapshot.currentGraphId
      const idChanged = graphId !== this._viewGraphId
      // POST 成功后临时 ID 会替换为服务器 ID，仍是同一个图谱的视图。
      const remapped = idChanged && this.syncService._resolveGraphId(this._viewGraphId) === graphId
      const graphChanged = idChanged && !remapped
      if (graphChanged) this.viewManager.loadForGraph(graphId)
      this._viewGraphId = graphId

      this.editor.onStoreUpdate()
      this._updateGraphSelector()
      // 切换时先加载目标视图，再同步和持久化；避免旧图谱覆盖目标筛选。
      this.viewManager.applyView({ layout: graphChanged })
      if (!change.transient) {
        this.syncService.scheduleSave(graphId, snapshot)
      }
    })
  }

  _initGraphSelector() {
    const graphSelect = document.getElementById('graph-select')
    graphSelect?.addEventListener('change', (e) => {
      const id = e.target.value
      if (id && window.kgStore) window.kgStore.switchGraph(id)
    })

    document.getElementById('btn-new-graph')?.addEventListener('click', async () => {
      if (window.kgStore) await window.kgStore.createGraph()
    })

    document.getElementById('btn-delete-graph')?.addEventListener('click', async () => {
      if (window.kgStore) await window.kgStore.deleteGraph(this.store.getCurrentGraphId())
    })

    document.getElementById('btn-rename-graph')?.addEventListener('click', () => {
      const id = this.store.getCurrentGraphId()
      const current = this.store.getGraphs().find((graph) => graph.id === id)?.name ?? ''
      const name = prompt('图谱名称：', current)?.trim().slice(0, 100)
      if (name && name !== current) this.store.renameGraph(id, name)
    })

    window.kgStore = {
      getGraphs: () => this.store.getGraphs(),
      getCurrentGraphId: () => this.store.getCurrentGraphId(),
      switchGraph: (id) => {
        if (!this.editor.resolveCurrentEdit?.()) {
          this._updateGraphSelector()
          return
        }
        const previousId = this.store.getCurrentGraphId()
        if (id !== previousId) this.syncService.saveNow(previousId)
        this.store.switchGraph(id)
        this.editor.deselect()
        this._updateGraphSelector()
        this.ui.syncInitialSelection()
        this.ui.closeAppMenuToCanvas()
      },
      createGraph: async () => {
        if (!this.editor.resolveCurrentEdit?.()) return
        const previousId = this.store.getCurrentGraphId()
        const name = prompt('新图谱名称：', '新图谱')
        if (!name) return
        this.syncService.saveNow(previousId)
        this.store.createGraph(name, '')
        this.viewManager.resetForGraph(this.store.getCurrentGraphId())
        await this.syncService.saveNow(this.store.getCurrentGraphId())
        this._updateGraphSelector()
        this.viewManager.applyView({ layout: true })
        this.editor.deselect()
        this._updateGraphSelector()
        this.ui.syncInitialSelection()
        this.ui.closeAppMenuToCanvas()
      },
      deleteGraph: async (id) => {
        if (!this.editor.resolveCurrentEdit?.()) return
        const nodes = this.store.getAllNodes()
        const onlyCenterNode = nodes.length === 1 && this.store.isRootNode(nodes[0].id)
        if (!onlyCenterNode && !confirm('确定删除这个图谱吗？')) return
        const graphId = String(id)
        let resolvedGraphId = graphId
        try {
          resolvedGraphId = (await this.syncService.deleteGraph(graphId)) ?? graphId
        } catch (error) {
          SidebarPanel.showToast(error?.message || '删除图谱失败，请稍后重试', true)
          this._updateGraphSelector()
          return
        }

        const targetGraphId = this.store.getGraphs().some((graph) => graph.id === resolvedGraphId)
          ? resolvedGraphId
          : graphId
        this.store.deleteGraph(targetGraphId)
        this.editor.deselect()
        this._updateGraphSelector()
        this.ui.syncInitialSelection()
        this.ui.closeAppMenuToCanvas()
      },
      refreshList: async () => {
        try {
          await this.syncService.loadGraphs()
        } catch {
          // 保留当前本地数据
        }
        this._updateGraphSelector()
      },
      selectAndFocus: (nodeId) => {
        this.ui.onSelect({ type: 'node', id: nodeId })
        this.graph.focusNode(nodeId)
      },
      editNode: (nodeId) => {
        this.ui.onActivate({ type: 'node', id: nodeId })
      },
      deleteNode: (nodeId) => {
        this.editor.deleteNodeById(nodeId)
      },
    }
  }

  _updateGraphSelector() {
    const select = document.getElementById('graph-select')
    if (!select) return
    const graphs = this.store.getGraphs()
    const currentId = this.store.getCurrentGraphId()
    select.innerHTML = graphs
      .map(
        (g) =>
          `<option value="${SidebarPanel.escapeHtml(g.id)}" ${g.id === currentId ? 'selected' : ''}>${SidebarPanel.escapeHtml(g.name || '未命名')}</option>`
      )
      .join('')

    const btnDelete = document.getElementById('btn-delete-graph')
    if (btnDelete) btnDelete.disabled = graphs.length <= 1
  }

  createWorkspaceController() {
    const { store, graph, editor, viewManager, syncService } = this
    return {
      getState: () => ({
        ...graph.getViewportState(),
        canUndo: store.canUndo(),
        canRedo: store.canRedo(),
        syncStatus: syncService.getStatus(),
        needsLogin: syncService.needsLogin(),
      }),
      subscribe: (listener) => {
        const stopStore = store.subscribe(listener)
        const stopView = viewManager.subscribe(listener)
        const stopSync = syncService.subscribe(listener)
        graph.cy.on('zoom', listener)
        return () => {
          stopStore()
          stopView()
          stopSync()
          graph.cy.off('zoom', listener)
        }
      },
      retrySync: () => syncService.retryNow(),
      undo: () => editor.handleGraphUndo(),
      redo: () => editor.handleGraphRedo(),
      zoomBy: (factor) => graph.zoomBy(factor),
      resetZoom: () => graph.zoomTo(1),
      fit: () => graph.fitVisibleGraph(),
      toggleMinimap: () => graph.toggleMinimap(),
    }
  }
}

export function bootstrapApplication(onReady) {
  const application = new KnowledgeGraphApplication()
  void application.init().then(() => {
    if (application.graph) onReady?.(application.createWorkspaceController())
  }).catch((error) => {
    console.error('应用初始化失败', error)
    SidebarPanel.showToast('应用初始化失败，请刷新后重试', true)
  })
  return application
}
