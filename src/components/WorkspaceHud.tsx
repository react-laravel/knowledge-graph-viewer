import { useEffect, useState } from 'react'

interface WorkspaceState {
  zoom: number
  minZoom: number
  maxZoom: number
  nodes: number
  edges: number
  canUndo: boolean
  canRedo: boolean
  syncStatus: 'saved' | 'saving' | 'unsynced' | 'offline'
  needsLogin: boolean
}

/** Command boundary: React never owns or operates a Cytoscape instance. */
export interface WorkspaceController {
  getState(): WorkspaceState
  subscribe(listener: () => void): () => void
  retrySync(): void
  undo(): void
  redo(): void
  zoomBy(factor: number): void
  resetZoom(): void
  fit(): void
  toggleMinimap(): boolean
}

function ControlIcon({ path }: { path: string }) {
  return (
    <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d={path} />
    </svg>
  )
}

function SyncStatus({ state, controller }: { state: WorkspaceState, controller: WorkspaceController }) {
  const { syncStatus, needsLogin } = state
  const reload = needsLogin || syncStatus === 'offline'
  let action: { label: string, title: string } | null = null
  if (syncStatus === 'offline') {
    action = { label: '未连接 · 刷新', title: '无法连接服务器，当前显示本机数据' }
  } else if (syncStatus === 'unsynced') {
    action = needsLogin
      ? { label: '未同步 · 重新登录', title: '登录已失效，修改已保存在本机，重新登录后会自动同步' }
      : { label: '未同步 · 重试', title: '修改已保存在本机，联网后会自动同步' }
  }

  return (
    <div id="sync-status" className="sync-status" data-status={syncStatus} role="status">
      {action
        ? <button type="button" title={action.title} onClick={() => reload ? window.location.reload() : controller.retrySync()}>{action.label}</button>
        : syncStatus === 'saving' ? '保存中…' : '已保存'}
    </div>
  )
}

export function WorkspaceHud({ controller }: { controller: WorkspaceController | null }) {
  const [state, setState] = useState<WorkspaceState | null>(null)
  const [minimapOpen, setMinimapOpen] = useState(false)

  useEffect(() => {
    if (!controller) return
    const update = () => setState(controller.getState())
    const unsubscribe = controller.subscribe(update)
    update()
    return () => {
      unsubscribe()
    }
  }, [controller])

  if (!controller || !state) return null

  return (
    <>
      <div className="workspace-history" data-ui-chrome="">
        <div className="canvas-control-group" role="group" aria-label="图谱历史">
          <button type="button" id="btn-undo" className="canvas-control" aria-label="撤销" title="撤销图谱修改" disabled={!state.canUndo} onPointerDown={(event) => event.preventDefault()} onClick={() => controller.undo()}>
            <ControlIcon path="M9 5 4 10l5 5M4 10h10a6 6 0 0 1 6 6v3" />
          </button>
          <button type="button" id="btn-redo" className="canvas-control" aria-label="重做" title="重做图谱修改" disabled={!state.canRedo} onPointerDown={(event) => event.preventDefault()} onClick={() => controller.redo()}>
            <ControlIcon path="m15 5 5 5-5 5M20 10H10a6 6 0 0 0-6 6v3" />
          </button>
        </div>
        <span id="canvas-stats" className="canvas-stats" role="status" aria-live="polite" aria-atomic="true">
          {state.nodes} 节点 · {state.edges} 关系
        </span>
        <SyncStatus state={state} controller={controller} />
      </div>
      <div className="canvas-control-group workspace-viewport" role="group" aria-label="画布视图" data-ui-chrome="">
        <button type="button" id="btn-zoom-in" className="canvas-control" aria-label="放大画布" title="放大画布" disabled={state.zoom >= state.maxZoom} onClick={() => controller.zoomBy(1.25)}>
          <ControlIcon path="M12 5v14M5 12h14" />
        </button>
        <button type="button" id="btn-reset-zoom" className="canvas-control canvas-zoom-value" aria-label={`当前缩放 ${Math.round(state.zoom * 100)}%，恢复 100%`} title="恢复 100%" onClick={() => controller.resetZoom()}>
          {Math.round(state.zoom * 100)}%
        </button>
        <button type="button" id="btn-zoom-out" className="canvas-control" aria-label="缩小画布" title="缩小画布" disabled={state.zoom <= state.minZoom} onClick={() => controller.zoomBy(0.8)}>
          <ControlIcon path="M5 12h14" />
        </button>
        <button type="button" id="btn-fit-view" className="canvas-control canvas-fit-control" aria-label="适应当前可见图谱" title="适应当前可见图谱" disabled={state.nodes === 0} onClick={() => controller.fit()}>
          <ControlIcon path="M9 4H4v5M15 4h5v5M4 15v5h5M20 15v5h-5M9 9h6v6H9z" />
        </button>
        <button type="button" id="btn-toggle-minimap" className="canvas-control minimap-toggle" aria-label="小地图" title="小地图" aria-pressed={minimapOpen} onClick={() => setMinimapOpen(controller.toggleMinimap())}>
          <ControlIcon path="m9 4-6 2v14l6-2 6 2 6-2V4l-6 2-6-2zM9 4v14M15 6v14" />
        </button>
      </div>
    </>
  )
}
