import { test, expect, type Dialog, type Page } from '@playwright/test'
import { authenticatePage } from './auth'

async function openAppMenu(page: Page) {
  const menu = page.locator('#app-menu')
  if (!await menu.evaluate((element) => element.classList.contains('app-menu-open'))) {
    await page.locator('#btn-app-menu').click()
  }
  await expect(menu).toHaveClass(/app-menu-open/)
  await expect(menu).toBeVisible()
}

async function openDataMenu(page: Page) {
  await openAppMenu(page)
  const disclosure = page.locator('#menu-data')
  if (!await disclosure.evaluate((element) => element.hasAttribute('open'))) {
    await disclosure.locator('summary').click()
  }
}

async function selectViewMode(page: Page, mode: 'focus' | 'expand' | 'full') {
  await page.locator('#view-mode-select').selectOption(mode)
  await expect(page.locator('#view-mode-select')).toHaveValue(mode)
}

async function createMindMap(page: Page, name = '技术') {
  await openAppMenu(page)
  page.once('dialog', (dialog) => dialog.accept(name))
  await page.click('#btn-new-graph')
  await expect.poll(() => page.evaluate(() => window.cy?.nodes().length ?? 0)).toBe(1)
  await expect.poll(() => page.evaluate(() => window.cy?.edges().length ?? 0)).toBe(0)
  await expect.poll(() => page.evaluate(() => document.activeElement?.id || '')).toBe('cy')
}

async function expectDesktopSidebarState(page: Page, open: boolean) {
  const sidebar = page.locator('#sidebar')
  const toggle = page.locator('#btn-sidebar-toggle')

  await expect(toggle).toHaveAttribute('aria-expanded', String(open))
  await expect(sidebar).toHaveAttribute('aria-hidden', String(!open))
  await expect(sidebar).toHaveJSProperty('inert', !open)

  if (!open) {
    await expect(sidebar).toHaveClass(/sidebar-collapsed/)
    await expect(sidebar).toBeHidden()
    return
  }

  await expect(sidebar).not.toHaveClass(/sidebar-collapsed/)
  await expect(sidebar).toBeVisible()
  const sidebarBox = await sidebar.boundingBox()
  const viewport = page.viewportSize()
  expect(sidebarBox).not.toBeNull()
  expect(sidebarBox?.x ?? -1).toBeGreaterThanOrEqual(0)
  expect((sidebarBox?.x ?? 0) + (sidebarBox?.width ?? 0)).toBeLessThanOrEqual((viewport?.width ?? 0) + 1)

  await expect.poll(() => page.evaluate(() => {
    const sidebar = document.getElementById('sidebar')
    const activeTab = document.querySelector('#sidebar .tab.active')
    const graphPane = document.getElementById('graph-pane')
    const cy = document.getElementById('cy')
    if (!sidebar || !activeTab || !graphPane || !cy) return null

    const tabRect = activeTab.getBoundingClientRect()
    const graphRect = graphPane.getBoundingClientRect()
    const cyRect = cy.getBoundingClientRect()
    const topElement = document.elementFromPoint(
      tabRect.left + tabRect.width / 2,
      tabRect.top + tabRect.height / 2
    )
    const canvasesFit = [...cy.querySelectorAll('canvas')].every((canvas) => (
      canvas.getBoundingClientRect().right <= graphRect.right + 1
    ))

    return {
      sidebarReceivesPointer: Boolean(topElement && sidebar.contains(topElement)),
      cyFitsGraphPane: cyRect.right <= graphRect.right + 1,
      canvasesFit,
    }
  })).toEqual({
    sidebarReceivesPointer: true,
    cyFitsGraphPane: true,
    canvasesFit: true,
  })
}

test.describe('知识图谱编辑器 - E2E', () => {
  test.beforeEach(async ({ page }) => {
    await authenticatePage(page)
    await page.goto('/')
    await page.waitForSelector('#cy canvas', { timeout: 10000 })
    await page.waitForFunction(() => window.kgStore && window.cy)
  })

  test('应该看到图谱、精简工具栏和侧边栏', async ({ page }) => {
    // 检查画布存在（至少一个 canvas 可见）
    const canvas = page.locator('#cy canvas').first()
    await expect(canvas).toBeVisible()

    // 检查侧边栏存在
    await expect(page.locator('#sidebar')).toBeVisible()
    await expect(page.locator('#app-toolbar')).toBeVisible()
    await expect(page.locator('#search-input')).toBeVisible()
    await expect(page.locator('#view-mode-select')).toBeVisible()

    // 图谱管理不常驻，打开菜单后才显示；桌面菜单保留快捷键。
    const select = page.locator('#graph-select')
    await expect(select).toBeHidden()
    await openAppMenu(page)
    await expect(select).toBeVisible()
    await expect(select.locator('option')).toHaveCount(1)
    await expect(page.locator('#menu-shortcuts')).toBeVisible()

    await page.keyboard.press('Escape')
    const graphPane = page.locator('#graph-pane')
    const sidebarToggle = page.locator('#btn-sidebar-toggle')
    const graphWidthBefore = (await graphPane.boundingBox())?.width ?? 0

    for (let cycle = 0; cycle < 3; cycle += 1) {
      await sidebarToggle.click()
      await expectDesktopSidebarState(page, false)
      await expect.poll(async () => (await graphPane.boundingBox())?.width ?? 0).toBeGreaterThan(graphWidthBefore)

      await sidebarToggle.click()
      await expectDesktopSidebarState(page, true)
      await expect.poll(async () => Math.abs(((await graphPane.boundingBox())?.width ?? 0) - graphWidthBefore)).toBeLessThanOrEqual(1)
    }

    // 浏览器恢复页面或响应式切换可能先改变 DOM；按钮必须以实际可见状态为准，
    // 不能依赖控制器里另一份可能过期的布尔值。
    await page.evaluate(() => {
      const sidebar = document.getElementById('sidebar')
      const toggle = document.getElementById('btn-sidebar-toggle')
      if (!sidebar) return
      sidebar.classList.add('sidebar-collapsed')
      sidebar.setAttribute('aria-hidden', 'true')
      sidebar.inert = true
      toggle?.setAttribute('aria-expanded', 'false')
    })
    await expectDesktopSidebarState(page, false)
    await sidebarToggle.click()
    await expectDesktopSidebarState(page, true)

    // 桌面端主菜单与侧边栏不是同一个抽屉。即使页面恢复让主菜单 DOM 与
    // 旧控制器状态短暂错位，关闭侧边栏后也不能把切换按钮永久设为 inert。
    await page.locator('#btn-app-menu').click()
    await expect(page.locator('#app-menu')).toHaveClass(/app-menu-open/)
    await page.evaluate(() => {
      const menu = document.getElementById('app-menu')
      const backdrop = document.getElementById('app-menu-backdrop')
      const controls = [
        document.getElementById('graph-pane'),
        document.getElementById('detail-panel'),
        document.querySelector('.toolbar-search-control'),
        document.getElementById('view-mode-select'),
        document.getElementById('btn-app-menu'),
        document.getElementById('btn-sidebar-toggle'),
      ]
      menu?.classList.remove('app-menu-open')
      menu?.setAttribute('aria-hidden', 'true')
      if (menu) menu.inert = true
      if (backdrop) backdrop.hidden = true
      controls.forEach((control) => {
        if (control instanceof HTMLElement) control.inert = false
      })
    })

    await sidebarToggle.click()
    await expectDesktopSidebarState(page, false)
    await expect(sidebarToggle).toHaveJSProperty('inert', false)
    await sidebarToggle.click()
    await expectDesktopSidebarState(page, true)
  })

  test('只有中心节点时删除图谱不需要确认', async ({ page }) => {
    await openAppMenu(page)
    page.once('dialog', (dialog) => dialog.accept('临时图谱'))
    await page.click('#btn-new-graph')
    await expect(page.locator('#graph-select option')).toHaveCount(2)

    const dialogs: string[] = []
    const acceptUnexpectedDialog = async (dialog: Dialog) => {
      dialogs.push(dialog.message())
      await dialog.accept()
    }
    page.on('dialog', acceptUnexpectedDialog)
    await openAppMenu(page)
    await page.click('#btn-delete-graph')
    await expect(page.locator('#graph-select option')).toHaveCount(1)
    expect(dialogs).toEqual([])
    page.off('dialog', acceptUnexpectedDialog)
  })

  test('图谱还有子节点时删除仍需要确认', async ({ page }) => {
    await openAppMenu(page)
    page.once('dialog', (dialog) => dialog.accept('有子节点的图谱'))
    await page.click('#btn-new-graph')
    await page.click('#btn-add-child-node')
    const childEditor = page.locator('.node-editor.editing textarea')
    await expect(childEditor).toBeFocused()
    await childEditor.fill('已命名子节点')
    await page.locator('#cy').click({ position: { x: 10, y: 10 } })
    await expect.poll(() => page.evaluate(() => window.cy?.nodes().length ?? 0)).toBe(2)

    let confirmation = ''
    page.once('dialog', async (dialog) => {
      confirmation = dialog.message()
      await dialog.dismiss()
    })
    await openAppMenu(page)
    await page.click('#btn-delete-graph')

    await expect.poll(() => confirmation).toBe('确定删除这个图谱吗？')
    await expect(page.locator('#graph-select option')).toHaveCount(2)
  })

  test('应该能搜索节点', async ({ page }) => {
    const searchInput = page.locator('#search-input')
    await searchInput.fill('贾母')
    await searchInput.press('Enter')

    // 搜索后应该能看到高亮的节点（canvas 上有变化）
    await page.waitForTimeout(500)
  })

  test('侧边栏树形列表应该显示节点', async ({ page }) => {
    // 切换到节点 tab
    await page.click('.tab[data-tab="tree"]')

    // 等待树渲染 - 应该有多个节点
    await expect(page.locator('#tree-view .tree-node').first()).toBeVisible()
  })

  test('节点列表应该能搜索', async ({ page }) => {
    await page.click('.tab[data-tab="tree"]')

    const treeSearch = page.locator('#tree-search-input')
    await treeSearch.fill('贾')
    await page.waitForTimeout(300)

    // 搜索后节点列表应该非空
    await expect(page.locator('#tree-view .tree-node').first()).toBeVisible()
  })

  test('展开/收起全部按钮应该能工作', async ({ page }) => {
    await page.click('.tab[data-tab="tree"]')

    const toggleBtn = page.locator('#btn-tree-toggle')
    await expect(toggleBtn).toBeVisible()

    // 初始状态应该是 ⊟（全部展开）
    await expect(toggleBtn).toHaveText('⊟')

    // 点击收起
    await toggleBtn.click()
    await expect(toggleBtn).toHaveText('⊞')

    // 点击展开
    await toggleBtn.click()
    await expect(toggleBtn).toHaveText('⊟')
  })

  test('节点列表点击节点应该高亮', async ({ page }) => {
    await page.click('.tab[data-tab="tree"]')

    await page.evaluate(() => {
      const label = document.querySelector('#tree-view [data-select]')
      if (!label) return
      window.kgStore.selectAndFocus(label.dataset.select)
    })
    await page.waitForTimeout(200)

    await expect(page.locator('#tree-view .tree-node.selected')).toHaveCount(1, { timeout: 2000 })
  })

  test('点击节点文字应该聚焦到该节点', async ({ page }) => {
    await page.click('.tab[data-tab="tree"]')

    // 找到贾母节点
    const jiaMu = page.locator('#tree-view .tree-node').filter({ hasText: '贾母' })
    if (await jiaMu.count() > 0) {
      await jiaMu.click()
      // 验证画布没有报错
      await page.waitForTimeout(300)
    }
  })
  test('节点树中的网址应在新标签页打开且不改变选择', async ({ page, context }) => {
    const url = 'https://example.com/tree-link'
    await context.route('https://example.com/**', (route) => route.fulfill({
      contentType: 'text/html',
      body: 'ok',
    }))
    await createMindMap(page)
    await page.keyboard.press('Tab')
    const editor = page.locator('.node-editor.editing textarea')
    await expect(editor).toBeFocused()
    await editor.fill(url)
    await page.locator('#sidebar').click({ position: { x: 20, y: 20 } })
    await page.click('.tab[data-tab="tree"]')
    await page.evaluate(() => window.kgStore.selectAndFocus('root'))

    const selected = page.locator('#tree-view .tree-node.selected')
    await expect(selected).toHaveAttribute('data-id', 'root')
    const link = page.locator('#tree-view [data-tree-link]')
    await expect(link).toHaveCount(1)
    const popupPromise = page.waitForEvent('popup')
    await link.click()
    const popup = await popupPromise
    await expect(popup).toHaveURL(url)
    await popup.close()
    // 节点选择有 220ms 的双击判定延迟，等它过去再确认选择未变。
    await page.waitForTimeout(300)
    await expect(selected).toHaveAttribute('data-id', 'root')

    // 点击行内空白处仍然选中该节点。
    const row = page.locator('#tree-view .tree-node').filter({ has: page.locator('[data-tree-link]') })
    await row.click({ position: { x: 3, y: 10 } })
    await expect(row).toHaveClass(/selected/)
  })


  test('节点树的编辑和删除按钮应该执行对应操作', async ({ page }) => {
    await page.click('.tab[data-tab="tree"]')
    const row = page.locator('#tree-view .tree-node').first()
    const nodeId = await row.getAttribute('data-id')
    if (!nodeId) return

    await row.hover()
    await row.locator('[data-edit]').click()
    const editor = page.locator('.node-editor.editing textarea')
    await expect(editor).toBeVisible()
    await expect(editor).toBeFocused()
    await editor.press('Escape')

    page.once('dialog', (dialog) => dialog.accept())
    await row.hover()
    await row.locator('[data-delete]').click()
    await expect
      .poll(() => page.evaluate((id) => window.cy?.getElementById(id).nonempty() ?? false, nodeId))
      .toBe(false)
    await expect(page.locator('#detail-content')).toContainText('选中节点或连线查看详情')
  })

  test('节点详情应该能添加注释和外部链接并持久保存', async ({ page }) => {
    const nodeId = await page.evaluate(() => window.cy?.$('node.selected').id() || '')
    if (!nodeId) return
    const nodeCount = await page.evaluate(() => window.cy?.nodes().length ?? 0)

    const note = page.locator('.detail-note-input')
    await expect(note).toBeVisible()
    await note.fill('这是节点的补充注释')
    await note.press('Tab')
    await expect.poll(() => page.evaluate(() => window.cy?.nodes().length ?? 0)).toBe(nodeCount)

    await page.locator('[data-add-link]').click()
    const linkRow = page.locator('[data-link-row]').last()
    await linkRow.locator('[data-link-title]').fill('参考资料')
    await linkRow.locator('[data-link-url]').fill('example.com/reference')
    await linkRow.locator('[data-link-url]').press('Enter')
    await expect(linkRow.locator('[data-link-url]')).toHaveValue('https://example.com/reference')
    await expect(linkRow.locator('[data-open-link]')).toHaveAttribute('href', 'https://example.com/reference')

    await page.reload()
    await page.waitForFunction(() => window.kgStore && window.cy)
    await page.evaluate((id) => window.kgStore.selectAndFocus(id), nodeId)
    await expect(page.locator('.detail-note-input')).toHaveValue('这是节点的补充注释')
    const savedLink = page.locator('[data-link-row]').filter({ has: page.locator('[value="参考资料"]') })
    await expect(savedLink.locator('[data-link-url]')).toHaveValue('https://example.com/reference')
    await expect(savedLink.locator('[data-open-link]')).toHaveAttribute('href', 'https://example.com/reference')
  })

  test('桌面端操作栏不应使用失焦后已删除的草稿节点', async ({ page }) => {
    await createMindMap(page)
    const actionBar = page.locator('#node-action-bar')
    const editor = page.locator('.node-editor.editing textarea')

    const expectOnlyRootWithoutOrphans = async () => {
      await expect.poll(() => page.evaluate(() => {
        const nodeIds = new Set(window.cy?.nodes().map((node) => node.id()) ?? [])
        const edges = window.cy?.edges().toArray() ?? []
        return {
          nodes: nodeIds.size,
          edges: edges.length,
          orphanEdges: edges.filter((edge) => (
            !nodeIds.has(edge.source().id()) || !nodeIds.has(edge.target().id())
          )).length,
        }
      })).toEqual({ nodes: 1, edges: 0, orphanEdges: 0 })
      await expect(actionBar).toBeHidden()
    }

    // 按下“子主题”时 textarea 会先 blur，未命名草稿随即被删除。
    // click 阶段不得继续用旧草稿 ID 创建子节点。
    await expect(actionBar).toBeVisible()
    await page.locator('#btn-add-child-node').click()
    await expect(editor).toBeFocused()
    await expect.poll(() => page.evaluate(() => window.cy?.nodes().length ?? 0)).toBe(2)
    await page.locator('#btn-add-child-node').click()
    await expectOnlyRootWithoutOrphans()

    // “同级”入口也要做同样的实时选择校验。
    await page.evaluate(() => window.kgStore.selectAndFocus('root'))
    await expect(actionBar).toBeVisible()
    await page.locator('#btn-add-child-node').click()
    await expect(editor).toBeFocused()
    await expect(page.locator('#btn-add-sibling-node')).toBeVisible()
    await page.locator('#btn-add-sibling-node').click()
    await expectOnlyRootWithoutOrphans()
  })

  test('桌面端应该能通过移动模式把已有节点移动到目标节点下', async ({ page }) => {
    page.once('dialog', (dialog) => dialog.accept())
    await selectViewMode(page, 'full')
    const sourceId = '贾母'
    const targetId = '刘姥姥'

    await page.evaluate((id) => window.kgStore.selectAndFocus(id), sourceId)
    await expect(page.locator('#node-action-bar')).toBeVisible()
    await page.locator('#btn-move-node').click()
    await expect(page.locator('#btn-cancel-move')).toBeVisible()
    await expect(page.locator('#node-action-label')).toContainText('新父节点')

    await page.evaluate((id) => {
      const node = window.cy?.getElementById(id)
      node?.emit('tap')
      node?.emit('onetap')
    }, targetId)
    await expect
      .poll(() =>
        page.evaluate(
          ({ source, target }) =>
            window.cy
              ?.edges()
              .filter(
                (edge) =>
                  edge.source().id() === target &&
                  edge.target().id() === source &&
                  edge.data('type') === '子节点'
              ).length ?? 0,
          { source: sourceId, target: targetId }
        )
      )
      .toBe(1)
    await expect(page.locator('#btn-move-node')).toBeVisible()
    await expect(page.locator('#btn-cancel-move')).toBeHidden()
  })

  test('手机尺寸下移动按钮应该便于点按并可取消', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 })
    await page.reload()
    await page.waitForSelector('#cy canvas', { timeout: 10000 })
    await page.waitForFunction(() => window.kgStore && window.cy)
    const actionBar = page.locator('#node-action-bar')
    const moveButton = page.locator('#btn-move-node')
    const toolbarSearch = page.locator('#search-input')
    const toolbarViewMode = page.locator('#view-mode-select')
    await expect(page.locator('#app-toolbar')).toBeVisible()
    await expect(toolbarSearch).toBeVisible()
    await expect(toolbarViewMode).toBeVisible()
    await expect(page.locator('#graph-select')).toBeHidden()
    await expect(page.locator('#menu-shortcuts')).toBeHidden()

    await toolbarSearch.fill('贾母')
    await page.locator('#btn-clear-search').click()
    await expect(toolbarSearch).toHaveValue('')

    await selectViewMode(page, 'expand')
    await selectViewMode(page, 'focus')

    await expect(actionBar).toBeVisible()
    await expect(moveButton).toBeVisible()

    const buttonBox = await moveButton.boundingBox()
    expect(buttonBox?.height ?? 0).toBeGreaterThanOrEqual(44)
    expect((await actionBar.boundingBox())?.width ?? 999).toBeLessThanOrEqual(370)

    await moveButton.click()
    await expect(page.locator('#btn-cancel-move')).toBeVisible()
    await page.locator('#btn-cancel-move').click()
    await expect(moveButton).toBeVisible()

    const sidebarButton = page.locator('#btn-sidebar-toggle')
    await sidebarButton.click()
    await expect(page.locator('#sidebar')).toHaveClass(/mobile-sidebar-open/)
    await expect(page.locator('.tab[data-tab="detail"]')).toBeVisible()
    await page.locator('.tab[data-tab="detail"]').click()
    await expect(page.locator('.detail-note-input')).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(page.locator('#sidebar')).not.toHaveClass(/mobile-sidebar-open/)
    await expect(sidebarButton).toBeFocused()

    await sidebarButton.click()
    await page.locator('.tab[data-tab="tree"]').click()
    await page.locator('#tree-view .tree-node').first().locator('[data-edit]').click()
    await expect(page.locator('#sidebar')).not.toHaveClass(/mobile-sidebar-open/)
    await expect(page.locator('.node-editor.editing textarea')).toBeFocused()
    await page.keyboard.press('Escape')

    const menuButton = page.locator('#btn-app-menu')
    await menuButton.click()
    await expect(page.locator('#graph-select')).toBeVisible()
    await expect(page.locator('#menu-shortcuts')).toBeHidden()
    await page.keyboard.press('Escape')
    await expect(page.locator('#app-menu')).not.toHaveClass(/app-menu-open/)
    await expect(menuButton).toBeFocused()

    await menuButton.click()
    page.once('dialog', (dialog) => dialog.accept('手机导图'))
    await page.click('#btn-new-graph')
    await page.evaluate(() => window.kgStore.selectAndFocus('root'))
    await expect(actionBar).toBeVisible()
    await expect(moveButton).toBeHidden()
    await expect(page.locator('#btn-add-sibling-node')).toBeHidden()
    await expect(page.locator('#btn-add-child-node')).toBeVisible()
    await sidebarButton.click()
    await page.locator('.tab[data-tab="view"]').click()
    await expect(page.locator('#mindmap-layout-section')).toBeVisible()
    await page.keyboard.press('Escape')
    await expect.poll(() => page.evaluate(() => ({
      locked: window.cy?.getElementById('root').locked(),
      grabbable: window.cy?.getElementById('root').grabbable(),
    }))).toEqual({ locked: true, grabbable: false })

    await page.locator('#btn-add-child-node').click()
    await expect(page.locator('.node-editor.editing textarea')).toBeFocused()
    await expect.poll(() => page.evaluate(() => window.cy?.nodes().length ?? 0)).toBe(2)
  })

  test('布局设置滑块应该能调整', async ({ page }) => {
    const repulsionSlider = page.locator('#layout-repulsion')
    await expect(repulsionSlider).toBeVisible()

    // 拖动滑块
    await repulsionSlider.fill('15000')
    await expect(page.locator('#val-repulsion')).toHaveText('15000')
  })

  test('高跳数关系图默认降噪并可切换查看全部关系', async ({ page }) => {
    await page.locator('#focus-depth').fill('5')
    const displayMode = page.locator('#edge-display-mode')
    await expect(displayMode).toHaveValue('smart')

    await expect.poll(() => page.evaluate(() => (
      window.cy?.edges('.edge-secondary').not('.kg-hidden').length ?? 0
    ))).toBeGreaterThan(0)

    const smartCounts = await page.evaluate(() => ({
      visible: window.cy?.edges().not('.kg-hidden').length ?? 0,
      primary: window.cy?.edges('.edge-primary').not('.kg-hidden').length ?? 0,
      secondary: window.cy?.edges('.edge-secondary').not('.kg-hidden').length ?? 0,
    }))
    expect(smartCounts.visible).toBeGreaterThan(0)
    expect(smartCounts.primary).toBeGreaterThan(0)
    expect(smartCounts.primary).toBeLessThanOrEqual(36)
    expect(smartCounts.secondary).toBeGreaterThan(0)
    expect(smartCounts.primary + smartCounts.secondary).toBe(smartCounts.visible)
    await expect(page.locator('#edge-display-hint')).toContainText('弱化')

    const secondaryEdgeId = await page.evaluate(() => window.cy?.edges('.edge-secondary').first().id() || '')
    const endpointId = await page.evaluate((edgeId) => window.cy?.getElementById(edgeId).source().id() || '', secondaryEdgeId)
    await page.evaluate((nodeId) => window.kgStore?.selectAndFocus(nodeId), endpointId)
    await expect.poll(() => page.evaluate((edgeId) => (
      window.cy?.getElementById(edgeId).hasClass('edge-context') ?? false
    ), secondaryEdgeId)).toBe(true)

    await displayMode.selectOption('all')
    await expect(page.locator('#edge-display-hint')).toContainText('显示全部')
    await expect.poll(() => page.evaluate(() => ({
      primary: window.cy?.edges('.edge-primary').length ?? 0,
      secondary: window.cy?.edges('.edge-secondary').length ?? 0,
    }))).toEqual({ primary: 0, secondary: 0 })
  })

  test('应用布局设置应该触发重新布局', async ({ page }) => {
    const applyBtn = page.locator('#btn-apply-layout')
    await expect(applyBtn).toBeVisible()

    await applyBtn.click()

    // 等待布局动画（proof 模式可能需要几秒）
    await page.waitForTimeout(2000)
  })

  test('新图谱中编辑节点时按 Tab 应该创建子节点并继续输入', async ({ page }) => {
    // 关系筛选和时间轴只属于带章节数据的《红楼梦》示例。
    await expect(page.locator('#relation-filter-section')).toBeVisible()
    await expect(page.locator('#timeline-section')).toBeVisible()
    await page.click('.tab[data-tab="tree"]')
    await openAppMenu(page)
    page.once('dialog', async (dialog) => dialog.accept('技术'))
    await page.click('#btn-new-graph')
    await expect(page.locator('#relation-filter-section')).toHaveClass(/hidden/)
    await expect(page.locator('#timeline-section')).toHaveClass(/hidden/)
    await expect
      .poll(() => page.evaluate(() => document.activeElement?.id || ''))
      .toBe('cy')

    // 新图谱创建后立即有且只有一个中心主题，不再等待第一次按键临时生成。
    await expect
      .poll(() => page.evaluate(() => window.cy?.nodes().length ?? 0))
      .toBe(1)
    const rootState = await page.evaluate(() => {
      const root = window.cy?.getElementById('root')
      return {
        label: root?.data('label'),
        isRoot: root?.data('isRoot'),
        mindMap: root?.data('mindMap'),
        locked: root?.locked(),
        grabbable: root?.grabbable(),
      }
    })
    expect(rootState).toMatchObject({
      label: '技术',
      isRoot: 'yes',
      mindMap: 'yes',
      locked: true,
      grabbable: false,
    })
    await expect(page.locator('#view-mode-select')).toHaveValue('full')
    // 思维导图中心固定，侧栏高级视图设置（设为中心等）不展示。
    await expect(page.locator('#advanced-view-section')).toHaveClass(/hidden/)
    await expect(page.locator('#network-layout-section')).toHaveClass(/hidden/)
    await expect(page.locator('#mindmap-layout-section')).not.toHaveClass(/hidden/)

    // Tab 在中心主题下创建一级主题并直接进入编辑。
    await page.keyboard.press('Tab')
    const editor = page.locator('.node-editor.editing textarea')
    await expect(editor).toBeVisible()
    await expect(editor).toBeFocused()
    await page.evaluate(() => window.cy?.zoom(3))
    await expect(editor).toHaveValue('新节点')
    await editor.fill('XPath')

    // 一级主题按 Enter 创建同级主题；中心本身不会产生第二个根。
    await editor.press('Enter')
    await expect(editor).toBeFocused()
    await expect(editor).toHaveValue('新节点')

    const typography = await page.evaluate(() => {
      const input = document.querySelector('.node-editor.editing textarea')
      const node = window.cy?.$('node.node-editing').first()
      const style = input ? getComputedStyle(input) : null
      return {
        editorFontSize: Number.parseFloat(style?.fontSize || '0'),
        nodeFontSize: node?.nonempty() ? Number.parseFloat(node.style('font-size')) * window.cy.zoom() : 0,
        editorColor: style?.color || '',
        nodeColor: node?.nonempty() ? node.style('color') : '',
      }
    })
    expect(Math.abs(typography.editorFontSize - typography.nodeFontSize)).toBeLessThan(0.5)
    expect(typography.editorColor.replace(/\s/g, '')).toBe(typography.nodeColor.replace(/\s/g, ''))

    await expect
      .poll(() => page.evaluate(() => window.cy?.nodes().length ?? 0))
      .toBe(3)
    await expect
      .poll(() => page.evaluate(() => window.cy?.edges().length ?? 0))
      .toBe(2)

    await editor.fill('Obsidian')
    await page.locator('#sidebar').click({ position: { x: 20, y: 20 } })
    await page.locator('#cy').focus()

    // 两个一级主题稳定分列中心左右，中心保持逻辑原点。
    await expect.poll(async () => page.evaluate(() => {
      const root = window.cy?.getElementById('root')
      const xpath = window.cy?.nodes().filter((node) => node.data('label') === 'XPath').first()
      const obsidian = window.cy?.nodes().filter((node) => node.data('label') === 'Obsidian').first()
      if (!root?.nonempty() || !xpath?.nonempty() || !obsidian?.nonempty()) return false
      const rootPos = root.position()
      const first = xpath.position()
      const second = obsidian.position()
      return Math.abs(rootPos.x) < 0.01
        && Math.abs(rootPos.y) < 0.01
        && first.x * second.x < 0
        && Math.abs(first.x) > 150
        && Math.abs(second.x) > 150
    })).toBe(true)

    // 新建主题是一次原子历史操作：一次撤销删除整个主题，
    // 一次重做恢复结构并自动重排，不能把恢复节点放回中心原点。
    await page.keyboard.press('Control+z')
    await expect.poll(() => page.evaluate(() => window.cy?.nodes().length ?? 0)).toBe(2)
    await page.keyboard.press('Control+Shift+z')
    await expect.poll(() => page.evaluate(() => window.cy?.nodes().length ?? 0)).toBe(3)
    await expect.poll(() => page.evaluate(() => {
      const root = window.cy?.getElementById('root')
      if (!root?.nonempty()) return false
      const rootPos = root.position()
      return window.cy.nodes().filter((node) => node.id() !== 'root').toArray().every((node) => {
        const pos = node.position()
        return Math.hypot(pos.x - rootPos.x, pos.y - rootPos.y) > 150
      })
    })).toBe(true)
    await expect.poll(() => page.evaluate(() => (
      window.cy?.nodes().toArray().some((node) => node.data('label') === 'Obsidian') ?? false
    ))).toBe(true)

    // 层级连线只能通过节点移动调整，不能直接改名或删除。
    const hierarchyEdgeId = await page.evaluate(() => window.cy?.edges('[hierarchy = "yes"]').first().id() || '')
    expect(hierarchyEdgeId).not.toBe('')
    await page.evaluate((id) => window.cy?.getElementById(id).emit('tap'), hierarchyEdgeId)
    await expect.poll(() => page.evaluate((id) => window.cy?.$('edge.selected').id() === id, hierarchyEdgeId)).toBe(true)
    await page.keyboard.press('Delete')
    await expect.poll(() => page.evaluate(() => window.cy?.edges().length ?? 0)).toBe(2)
    await expect(page.locator('#toast')).toContainText('层级连线')

    await page.evaluate(() => window.kgStore.selectAndFocus('root'))
    await expect(page.locator('#node-action-bar')).toBeVisible()
    await expect(page.locator('#btn-move-node')).toBeHidden()
    await expect(page.locator('#btn-add-child-node')).toBeVisible()
    await page.click('.tab[data-tab="tree"]')
    await expect(page.locator('#tree-view [data-id="root"] [data-delete]')).toHaveCount(0)
    await expect(page.locator('#tree-view [data-select]').filter({ hasText: 'XPath' })).toBeVisible()
    await expect(page.locator('#tree-view [data-select]').filter({ hasText: 'Obsidian' })).toBeVisible()

    // 在 XPath 下再挂一层，用于验证「收缩」只收起二级及以下。
    await page.evaluate(() => window.kgStore.selectAndFocus(
      window.cy?.nodes().filter((node) => node.data('label') === 'XPath').first().id()
    ))
    await page.locator('#cy').focus()
    await page.keyboard.press('Tab')
    await expect(editor).toBeFocused()
    await editor.fill('二级主题')
    await page.locator('#sidebar').click({ position: { x: 20, y: 20 } })
    await page.click('.tab[data-tab="tree"]')
    await expect(page.locator('#tree-view [data-select]').filter({ hasText: '二级主题' })).toBeVisible()

    await page.locator('#btn-tree-toggle').click()
    await expect(page.locator('#tree-view [data-select]').filter({ hasText: 'XPath' })).toBeVisible()
    await expect(page.locator('#tree-view [data-select]').filter({ hasText: 'Obsidian' })).toBeVisible()
    await expect(page.locator('#tree-view [data-select]').filter({ hasText: '二级主题' })).toBeHidden()
    await page.locator('#btn-tree-toggle').click()
    await expect(page.locator('#tree-view [data-select]').filter({ hasText: '二级主题' })).toBeVisible()
  })

  test('非中心主题按 Tab 创建的子主题应该排在父主题外侧且不与中心重叠', async ({ page }) => {
    await createMindMap(page)

    await page.keyboard.press('Tab')
    const editor = page.locator('.node-editor.editing textarea')
    await expect(editor).toBeFocused()
    await editor.fill('XPath')
    await editor.press('Enter')
    await editor.fill('AI')

    const aiId = await page.evaluate(() => window.cy?.nodes('.node-editing').first().id() || '')
    expect(aiId).not.toBe('')
    await selectViewMode(page, 'focus')
    await expect(page.locator('#advanced-view-section')).toHaveClass(/hidden/)
    const existingNodeIds = await page.evaluate(() => window.cy?.nodes().map((node) => node.id()) ?? [])

    // 真实交互里用户会先单击 AI 再立刻按 Tab。单击专属副作用仍需等待
    // onetap 判定，但当前节点必须立即同步，不能继续沿用旧的中心主题。
    await page.evaluate(() => window.kgStore.selectAndFocus('root'))
    const aiPoint = await page.evaluate((id) => {
      const pane = document.getElementById('cy')?.getBoundingClientRect()
      const position = window.cy?.getElementById(id).renderedPosition()
      return pane && position
        ? { x: pane.left + position.x, y: pane.top + position.y }
        : null
    }, aiId)
    expect(aiPoint).not.toBeNull()
    if (!aiPoint) throw new Error('AI 节点坐标不可用')
    await page.mouse.click(aiPoint.x, aiPoint.y)
    await page.keyboard.press('Tab')
    await expect(editor).toBeFocused()
    await expect(editor).toHaveValue('新节点')

    await expect.poll(() => page.evaluate(({ aiId, existingNodeIds }) => {
      const root = window.cy?.getElementById('root')
      const parent = window.cy?.getElementById(aiId)
      const child = window.cy?.nodes().filter((node) => !existingNodeIds.includes(node.id())).first()
      if (!root?.nonempty() || !parent?.nonempty() || !child?.nonempty()) return false

      const hierarchyEdge = window.cy?.edges('[hierarchy = "yes"]').filter((edge) => (
        edge.source().id() === parent.id() && edge.target().id() === child.id()
      )).first()
      const rootPos = root.position()
      const parentPos = parent.position()
      const childPos = child.position()
      const parentOffset = parentPos.x - rootPos.x
      const childOffset = childPos.x - rootPos.x
      const cyRect = document.getElementById('cy')?.getBoundingClientRect()
      const editorRect = document.querySelector('.node-editor.editing')?.getBoundingClientRect()
      const childRect = child.renderedBoundingBox()
      const editorAligned = cyRect && editorRect
        ? Math.hypot(
          editorRect.left + editorRect.width / 2 - (cyRect.left + childRect.x1 + childRect.w / 2),
          editorRect.top + editorRect.height / 2 - (cyRect.top + childRect.y1 + childRect.h / 2)
        ) < 3
        : false

      return hierarchyEdge?.nonempty()
        && editorAligned
        && !child.hasClass('kg-hidden')
        && Math.sign(childOffset) === Math.sign(parentOffset)
        && Math.abs(childOffset) > Math.abs(parentOffset) + 100
        && Math.hypot(childPos.x - rootPos.x, childPos.y - rootPos.y) > 150
        && Math.hypot(childPos.x - parentPos.x, childPos.y - parentPos.y) > 100
    }, { aiId, existingNodeIds })).toBe(true)
    await expect(page.locator('#view-mode-select')).toHaveValue('focus')
  })

  test('未命名子主题不应连续累积，取消后应完整移除', async ({ page }) => {
    await createMindMap(page)
    const editor = page.locator('.node-editor.editing textarea')

    // 第一次 Tab 只创建一个待命名草稿；草稿未命名前，
    // 继续 Tab / Enter 不应生成更多“新节点”。
    await page.keyboard.press('Tab')
    await expect(editor).toBeFocused()
    await expect(editor).toHaveValue('新节点')
    await expect.poll(() => page.evaluate(() => window.cy?.nodes().length ?? 0)).toBe(2)
    await expect.poll(() => page.evaluate(() => window.cy?.edges().length ?? 0)).toBe(1)

    // 没有可重做内容时，快捷键不能让编辑器丢失草稿追踪状态。
    await editor.press('Control+Shift+z')
    await expect(editor).toBeFocused()
    await expect(editor).toHaveValue('新节点')

    await editor.press('Tab')
    await editor.press('Enter')
    await expect(editor).toBeFocused()
    await expect.poll(() => page.evaluate(() => window.cy?.nodes().length ?? 0)).toBe(2)
    await expect.poll(() => page.evaluate(() => window.cy?.edges().length ?? 0)).toBe(1)

    // Esc 取消新建草稿时，节点和层级边都必须回到初始状态。
    await editor.press('Escape')
    await expect(editor).toBeHidden()
    await expect.poll(() => page.evaluate(() => window.cy?.nodes().length ?? 0)).toBe(1)
    await expect.poll(() => page.evaluate(() => window.cy?.edges().length ?? 0)).toBe(0)

    // Escape 是明确取消，即使已经输入文字也不应把草稿转成正式节点。
    await page.evaluate(() => window.kgStore.selectAndFocus('root'))
    await page.keyboard.press('Tab')
    await expect(editor).toBeFocused()
    await editor.fill('将取消的节点')
    await editor.press('Escape')
    await expect.poll(() => page.evaluate(() => window.cy?.nodes().length ?? 0)).toBe(1)
    await expect.poll(() => page.evaluate(() => window.cy?.edges().length ?? 0)).toBe(0)

    // 点击空白画布也是取消未命名草稿，不能默认保存“新节点”。
    await page.evaluate(() => window.kgStore.selectAndFocus('root'))
    await page.keyboard.press('Tab')
    await expect(editor).toBeFocused()
    await page.locator('#cy').click({ position: { x: 10, y: 10 } })
    await expect(editor).toBeHidden()
    await expect.poll(() => page.evaluate(() => window.cy?.nodes().length ?? 0)).toBe(1)
    await expect.poll(() => page.evaluate(() => window.cy?.edges().length ?? 0)).toBe(0)

    // 输入有效名称后失焦则应正常提交，且只新增一个节点。
    await page.evaluate(() => window.kgStore.selectAndFocus('root'))
    await page.keyboard.press('Tab')
    await expect(editor).toBeFocused()
    await editor.fill('AI')
    await page.locator('#cy').click({ position: { x: 10, y: 10 } })
    await expect(editor).toBeHidden()
    await expect.poll(() => page.evaluate(() => window.cy?.nodes().length ?? 0)).toBe(2)
    await expect.poll(() => page.evaluate(() => window.cy?.edges().length ?? 0)).toBe(1)
    await expect.poll(() => page.evaluate(() => (
      window.cy?.nodes().map((node) => node.data('label')).sort() ?? []
    ))).toEqual(['AI', '技术'])
    await expect.poll(() => page.evaluate(() => {
      const edge = window.cy?.edges('[hierarchy = "yes"]').first()
      return edge?.nonempty() ? [edge.source().id(), edge.target().data('label')] : []
    })).toEqual(['root', 'AI'])
  })

  test('历史未完成节点应能安全清理并撤销恢复', async ({ page }) => {
    await createMindMap(page)
    const editor = page.locator('.node-editor.editing textarea')

    // 模拟旧版已经持久化的占位节点：节点名和 ID 都是“新节点”，
    // 且只有一条父级层级边。先输入再改回占位名，使它正常结束草稿状态。
    await page.keyboard.press('Tab')
    await expect(editor).toBeFocused()
    await editor.fill('临时名称')
    await editor.fill('新节点')
    await page.locator('#cy').click({ position: { x: 10, y: 10 } })
    const removableId = await page.evaluate(() => (
      window.cy?.nodes().filter((node) => node.data('label') === '新节点').first().id() ?? ''
    ))
    expect(removableId).not.toBe('')

    // 同名节点如果有注释就是有意义的用户数据，必须保留。
    await page.evaluate(() => window.kgStore.selectAndFocus('root'))
    await page.keyboard.press('Tab')
    await expect(editor).toBeFocused()
    await editor.fill('临时名称')
    await editor.fill('新节点')
    await page.locator('#cy').click({ position: { x: 10, y: 10 } })
    const protectedId = await page.evaluate((existingId) => (
      window.cy?.nodes()
        .filter((node) => node.id() !== existingId && node.data('label') === '新节点')
        .first()
        .id() ?? ''
    ), removableId)
    expect(protectedId).not.toBe('')

    await page.evaluate((nodeId) => window.kgStore.selectAndFocus(nodeId), protectedId)
    const note = page.locator('.detail-note-input')
    await expect(note).toBeVisible()
    await note.fill('这是需要保留的说明')
    await page.locator('#cy').click({ position: { x: 10, y: 10 } })

    await openDataMenu(page)
    const cleanupButton = page.locator('#btn-cleanup-placeholders')
    await expect(cleanupButton).toBeVisible()
    await expect(cleanupButton).toHaveText('清理未完成节点（1）')

    let cleanupMessage = ''
    page.once('dialog', (dialog) => {
      cleanupMessage = dialog.message()
      return dialog.accept()
    })
    await cleanupButton.click()
    expect(cleanupMessage).toContain(`技术 > ${removableId}`)
    await expect.poll(() => page.evaluate((nodeId) => (
      window.cy?.getElementById(nodeId).nonempty() ?? false
    ), removableId)).toBe(false)
    await expect.poll(() => page.evaluate((nodeId) => (
      window.cy?.getElementById(nodeId).nonempty() ?? false
    ), protectedId)).toBe(true)
    await expect.poll(() => page.evaluate((nodeId) => (
      window.cy?.getElementById(nodeId).data('label') ?? ''
    ), protectedId)).toBe('新节点')

    // 清理是一次原子历史操作，一次撤销即恢复被清理节点。
    await page.locator('#cy').focus()
    await page.keyboard.press('Control+z')
    await expect.poll(() => page.evaluate((nodeId) => (
      window.cy?.getElementById(nodeId).nonempty() ?? false
    ), removableId)).toBe(true)
    await expect.poll(() => page.evaluate((nodeId) => (
      window.cy?.getElementById(nodeId).nonempty() ?? false
    ), protectedId)).toBe(true)

    await openDataMenu(page)
    await expect(cleanupButton).toBeVisible()
    await expect(cleanupButton).toHaveText('清理未完成节点（1）')
  })

  test('思维导图中心主题不能通过删除键或空格拖拽移动', async ({ page }) => {
    await createMindMap(page)
    await page.evaluate(() => window.kgStore.selectAndFocus('root'))

    await page.keyboard.press('Delete')
    await expect.poll(() => page.evaluate(() => window.cy?.getElementById('root').nonempty() ?? false)).toBe(true)
    await expect(page.locator('#toast')).toContainText('中心')

    const before = await page.evaluate(() => {
      const node = window.cy?.getElementById('root')
      const pane = document.getElementById('cy')?.getBoundingClientRect()
      const rendered = node?.renderedPosition()
      const position = node?.position()
      return pane && rendered && position
        ? { point: { x: pane.left + rendered.x, y: pane.top + rendered.y }, position }
        : null
    })
    expect(before).not.toBeNull()
    if (!before) throw new Error('中心主题坐标不可用')

    await page.keyboard.down(' ')
    await page.mouse.move(before.point.x, before.point.y)
    await page.mouse.down()
    await page.mouse.move(before.point.x + 100, before.point.y + 80, { steps: 8 })
    await page.mouse.up()
    await page.keyboard.up(' ')

    const after = await page.evaluate(() => window.cy?.getElementById('root').position() ?? null)
    if (!after) throw new Error('中心主题坐标不可用')
    expect(after.x).toBeCloseTo(before.position.x, 4)
    expect(after.y).toBeCloseTo(before.position.y, 4)
    await expect.poll(() => page.evaluate(() => ({
      locked: window.cy?.getElementById('root').locked(),
      grabbable: window.cy?.getElementById('root').grabbable(),
    }))).toEqual({ locked: true, grabbable: false })
  })

  test('单击画布节点只选择，双击才进入编辑并能改名', async ({ page }) => {
    await page.waitForTimeout(1500)
    page.once('dialog', (dialog) => dialog.accept())
    await selectViewMode(page, 'full')
    const nodeId = await page.evaluate(() => {
      const node = window.cy
        ?.nodes()
        .filter((item) => !item.isParent() && !item.selected() && !item.hasClass('kg-hidden'))
        .first()
      return node?.nonempty() ? node.id() : window.cy?.$('node.selected').id() || ''
    })
    if (!nodeId) return

    // 单击只选择，不进入编辑，也不能改变用户手动选择的“显示全部”模式。
    const clickPoint = await page.evaluate((id) => {
      const node = window.cy?.getElementById(id)
      const pane = document.getElementById('cy')?.getBoundingClientRect()
      const pos = node?.renderedPosition()
      return pane && pos ? { x: pane.left + pos.x, y: pane.top + pos.y } : null
    }, nodeId)
    expect(clickPoint).not.toBeNull()
    await page.mouse.click(clickPoint.x, clickPoint.y)
    const editor = page.locator('.node-editor.editing textarea')
    await expect
      .poll(() => page.evaluate((id) => window.cy?.$('node.selected').id() === id, nodeId))
      .toBe(true)
    await expect(editor).toBeHidden()
    await expect(page.locator('#view-mode-select')).toHaveValue('full')

    // 双击是显式编辑动作，且不会附带聚焦或切换视图模式。
    await page.mouse.dblclick(clickPoint.x, clickPoint.y)
    await expect(editor).toBeVisible()
    await expect(editor).toBeFocused()
    await editor.fill('双击改名')
    await page.locator('#btn-app-menu').click()
    await expect
      .poll(() => page.evaluate((id) => window.cy?.getElementById(id).data('label') || '', nodeId))
      .toBe('双击改名')
    await expect(page.locator('#view-mode-select')).toHaveValue('full')
    await page.keyboard.press('Escape')
  })

  test('中心展开模式下单击只选择，点“设为中心”才切换中心', async ({ page }) => {
    await expect(page.locator('#view-mode-select')).toHaveValue('focus')
    const beforeLabel = (await page.locator('#val-focus-node').textContent())?.trim() || ''
    const target = await page.evaluate(() => {
      const focusLabel = document.getElementById('val-focus-node')?.textContent?.trim()
      const node = window.cy?.nodes().filter((item) => (
        !item.isParent()
        && !item.hasClass('kg-hidden')
        && item.data('label') !== focusLabel
      )).first()
      return node?.nonempty()
        ? { id: node.id(), label: node.data('label') }
        : null
    })
    if (!target) return

    await page.evaluate((id) => window.cy?.getElementById(id).emit('tap'), target.id)
    await expect
      .poll(() => page.evaluate((id) => window.cy?.$('node.selected').id() === id, target.id))
      .toBe(true)
    await expect(page.locator('#val-focus-node')).toHaveText(beforeLabel)
    await expect(page.locator('#btn-set-focus')).toBeEnabled()

    await page.locator('#btn-set-focus').click()
    await expect(page.locator('#val-focus-node')).toHaveText(target.label)
    await expect(page.locator('#view-mode-select')).toHaveValue('focus')
  })

  test('未归入家族方框的节点（如刘姥姥）应该能点击选中', async ({ page }) => {
    await openDataMenu(page)
    page.once('dialog', (dialog) => dialog.accept())
    await page.click('#btn-reset')
    await page.waitForTimeout(2000)

    await page.click('.tab[data-tab="tree"]')
    const liu = page.locator('#tree-view .tree-node').filter({ hasText: '刘姥姥' })
    await liu.click()
    await page.waitForTimeout(300)

    const selectedId = await page.evaluate(() => window.cy?.$('node.selected').id() || '')
    expect(selectedId).toBe('刘姥姥')
  })

  test('Esc 应该取消选择', async ({ page }) => {
    await page.click('.tab[data-tab="tree"]')
    const firstNode = page.locator('#tree-view .tree-node').first()
    await firstNode.click()
    await page.waitForTimeout(200)

    await page.keyboard.press('Escape')
    await page.waitForTimeout(300)

    const selectedCount = await page.locator('#tree-view .tree-node.selected').count()
    expect(selectedCount).toBe(0)
  })

  test('导出按钮应该能触发下载', async ({ page }) => {
    const downloadPromise = page.waitForEvent('download', { timeout: 5000 }).catch(() => null)

    await openDataMenu(page)
    await page.click('#btn-export')

    const download = await downloadPromise
    if (download) {
      expect(download.suggestedFilename()).toContain('knowledge-graph')
    }
  })

  test('重新布局按钮应该能工作', async ({ page }) => {
    await openDataMenu(page)
    await page.click('#btn-layout')
    await page.waitForTimeout(2000)
  })

  test('重置按钮应该恢复默认数据', async ({ page }) => {
    await openDataMenu(page)

    page.once('dialog', (dialog) => dialog.accept())
    await page.click('#btn-reset')
    await page.waitForTimeout(500)
  })
})
