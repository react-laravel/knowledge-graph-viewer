export function AppMenu() {
  return (
    <aside id="app-menu" className="app-menu" aria-label="主菜单" aria-hidden="true" inert data-ui-chrome="">
      <div className="app-menu-header">
        <strong>菜单</strong>
        <button type="button" className="btn btn-icon" id="btn-app-menu-close" aria-label="关闭主菜单">×</button>
      </div>

      <div className="app-menu-content">
        <section className="menu-section menu-graph-section" aria-labelledby="menu-graph-heading">
          <h2 id="menu-graph-heading">图谱管理</h2>
          <div className="graph-selector">
            <select id="graph-select" title="选择图谱" aria-label="选择图谱" />
            <div className="graph-selector-actions">
              <button className="btn btn-icon" id="btn-new-graph" title="新建图谱" aria-label="新建图谱">+</button>
              <button className="btn btn-icon" id="btn-rename-graph" title="重命名图谱" aria-label="重命名图谱">✎</button>
              <button className="btn btn-icon danger-icon" id="btn-delete-graph" title="删除图谱" aria-label="删除图谱">×</button>
            </div>
          </div>
        </section>

        <details className="menu-disclosure" id="menu-data">
          <summary>数据</summary>
          <div id="panel-data" className="menu-disclosure-content">
            <p className="hint">修改会自动同步到服务器，未同步的部分保留在本机</p>
            <button className="btn btn-block" id="btn-export">导出 JSON</button>
            <button className="btn btn-block" id="btn-import">导入 JSON</button>
            <input type="file" id="file-import" accept=".json" />
            <button className="btn btn-block" id="btn-layout">重新布局</button>
            <button className="btn danger btn-block" id="btn-cleanup-placeholders" hidden>清理未完成节点</button>
            <button className="btn danger btn-block" id="btn-reset">恢复默认示例</button>
          </div>
        </details>
      </div>

      <div className="account-bar">
        <span id="auth-user-name" className="account-name" />
        <button type="button" className="btn btn-sm" id="btn-logout">退出</button>
      </div>
    </aside>
  )
}
