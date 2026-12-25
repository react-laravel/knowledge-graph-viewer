import { test, expect, type Page } from '@playwright/test'
import { authenticatePage } from './auth'

test.use({ viewport: { width: 390, height: 664 }, hasTouch: true })

const url = 'https://example.com/page'

async function openGraph(page: Page) {
  await authenticatePage(page)
  await page.addInitScript(() => {
    if (localStorage.getItem('kg-viewer-data')) return
    // 一条长链：默认只显示中心附近的节点，远端节点需要搜索才能找到。
    const labels = ['中心', '甲', '乙', '丙', '远方节点', 'https://example.com/page']
    localStorage.setItem('kg-viewer-data', JSON.stringify({
      graphs: [{ id: 'mobile', name: '手机测试' }],
      currentGraphId: 'mobile',
      dataMap: {
        mobile: {
          nodes: labels.map((label, index) => ({ id: `n${index}`, label, important: index === 0 ? 'yes' : '' })),
          edges: labels.slice(1).map((_label, index) => ({
            id: `e${index}`, source: `n${index}`, target: `n${index + 1}`, type: index === 3 ? '秘密往来' : '朋友', category: 'social',
          })),
        },
      },
    }))
    localStorage.setItem('kg-viewer-view', JSON.stringify({ mobile: { viewMode: 'focus', focusNodeId: 'n0', focusDepth: 1 } }))
  })
  await page.goto('/')
  await page.waitForFunction(() => window.kgStore && window.cy?.nodes().length)
  await expect(page.locator('#btn-fit-view')).toBeVisible()
}

/** 节点中心相对画布的位置，0.5 为正中。 */
function nodePosition(page: Page, id: string) {
  return page.evaluate((nodeId) => {
    const { x, y } = window.cy.getElementById(nodeId).renderedPosition()
    return { x: x / window.cy.width(), y: y / window.cy.height(), zoom: window.cy.zoom() }
  }, id)
}

test('手机端打开示例图谱时文字应可读并以中心节点为焦点', async ({ page }) => {
  await authenticatePage(page)
  await page.goto('/')
  await page.waitForFunction(() => window.kgStore && window.cy?.nodes().length)
  await expect.poll(async () => {
    const { x, y, zoom } = await nodePosition(page, '贾母')
    return zoom >= 0.8 && Math.abs(x - 0.5) < 0.02 && Math.abs(y - 0.5) < 0.02
  }).toBe(true)
  // “适应”按钮仍然显示全图。
  await page.locator('#btn-fit-view').tap()
  expect(await page.evaluate(() => window.cy.zoom())).toBeLessThan(0.8)
})

test('手机端编辑时应放大到可读字号并避开键盘', async ({ page }) => {
  await openGraph(page)
  await page.evaluate(() => window.kgStore.selectAndFocus('n0'))
  await page.evaluate(() => window.cy.zoom(0.2))
  await page.locator('#btn-edit-selected-node').tap()
  const input = page.locator('.node-editor.editing textarea')
  await expect(input).toBeFocused()
  expect(await input.evaluate((element) => parseFloat(getComputedStyle(element).fontSize))).toBeGreaterThanOrEqual(16)
  const { x, y } = await nodePosition(page, 'n0')
  expect(x).toBeCloseTo(0.5, 1)
  expect(y).toBeLessThan(0.45)
  for (const selector of ['#search-input', '#view-mode-select']) {
    expect(await page.locator(selector).evaluate((element) => parseFloat(getComputedStyle(element).fontSize))).toBeGreaterThanOrEqual(16)
  }
})

test('旋转屏幕后应保持画面中心', async ({ page }) => {
  await openGraph(page)
  await page.evaluate(() => window.kgStore.selectAndFocus('n0'))
  await page.setViewportSize({ width: 844, height: 390 })
  await expect.poll(async () => {
    const { x, y } = await nodePosition(page, 'n0')
    return Math.abs(x - 0.5) < 0.02 && Math.abs(y - 0.5) < 0.02
  }).toBe(true)
})

test('搜索结果可以定位到当前隐藏的节点和关系', async ({ page }) => {
  await openGraph(page)
  const isHidden = (id: string) => page.evaluate((target) => window.cy.getElementById(target).hasClass('kg-hidden'), id)
  expect(await isHidden('n4')).toBe(true)

  const search = page.locator('#search-input')
  const options = page.locator('#search-results [role="option"]')
  await search.fill('远方')
  await expect(options).toHaveCount(1)
  await options.first().tap()
  await expect(page.locator('#search-results')).toBeHidden()
  expect(await isHidden('n4')).toBe(false)
  await expect(page.locator('#node-action-label')).toContainText('远方节点')
  const position = await nodePosition(page, 'n4')
  expect(position.x).toBeCloseTo(0.5, 1)
  expect(position.y).toBeCloseTo(0.5, 1)

  await search.fill('秘密')
  await search.press('Enter')
  await expect(page.locator('#node-action-label')).toHaveText('关系：秘密往来')

  await search.fill('不存在')
  await expect(page.locator('#search-results')).toContainText('没有匹配')
  await search.press('Escape')
  await expect(page.locator('#search-results')).toBeHidden()
})

test('操作栏可以关联、删除和打开链接', async ({ page, context }) => {
  await openGraph(page)
  await context.route('https://example.com/**', (route) => route.fulfill({ contentType: 'text/html', body: 'ok' }))
  const label = page.locator('#node-action-label')
  const more = page.locator('#btn-node-more')
  await page.evaluate(() => window.kgStore.selectAndFocus('n0'))

  await more.tap()
  await page.locator('#btn-link-node').tap()
  await expect(label).toContainText('关联的节点')
  await page.locator('#btn-cancel-move').tap()
  await expect(label).toHaveText('已选：中心')

  await more.tap()
  await page.locator('#btn-link-node').tap()
  await page.evaluate(() => window.kgStore.selectAndFocus('n2'))
  await expect.poll(() => page.evaluate(() => window.cy.edges().filter((edge) => edge.data('type') === '关联').length)).toBe(1)
  await page.locator('.edge-editor.editing input').press('Enter')
  await expect(label).toHaveText('关系：关联')
  await more.tap()
  await page.locator('#btn-delete-selected').tap()
  await expect.poll(() => page.evaluate(() => window.cy.edges().filter((edge) => edge.data('type') === '关联').length)).toBe(0)

  await page.evaluate(() => window.kgStore.selectAndFocus('n5'))
  const popup = page.waitForEvent('popup')
  await page.locator('#btn-open-node-link').tap()
  await expect(await popup).toHaveURL(url)

  page.once('dialog', (dialog) => dialog.accept())
  await more.tap()
  await page.locator('#btn-delete-selected').tap()
  await expect.poll(() => page.evaluate(() => window.cy.getElementById('n5').length)).toBe(0)
  await expect(page.locator('#node-action-bar')).toBeHidden()
})

test('小地图默认收起，图谱可以重命名', async ({ page }) => {
  await openGraph(page)
  const minimap = page.locator('#minimap')
  await expect(minimap).toBeHidden()
  await page.locator('#btn-toggle-minimap').tap()
  await expect(minimap).toBeVisible()

  await page.locator('#btn-app-menu').tap()
  page.once('dialog', (dialog) => dialog.accept('新名字'))
  await page.locator('#btn-rename-graph').tap()
  await expect(page.locator('#graph-select option:checked')).toHaveText('新名字')
})

test.describe('桌面端', () => {
  test.use({ viewport: { width: 1280, height: 720 }, hasTouch: false })

  test('工具栏问号按钮可以打开快捷键', async ({ page }) => {
    await openGraph(page)
    await page.locator('#btn-shortcuts').click()
    await expect(page.locator('#shortcuts-dialog')).toBeVisible()
  })
})
