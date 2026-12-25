const MAX_RESULTS = 30

/** 按名称匹配节点、按类型匹配业务关系；名称开头匹配的排在前面。 */
export function buildSearchResults(query, { nodes = [], edges = [] }, limit = MAX_RESULTS) {
  const q = String(query ?? '').trim().toLowerCase()
  if (!q) return { items: [], total: 0 }

  const labelById = new Map(nodes.map((node) => [node.id, node.label]))
  const rank = (label) => (label.toLowerCase().startsWith(q) ? 0 : 1)
  const nodeItems = nodes
    .filter((node) => !node.draft && node.label.toLowerCase().includes(q))
    .sort((a, b) => rank(a.label) - rank(b.label) || a.label.length - b.label.length)
    .map((node) => ({
      kind: 'node',
      id: node.id,
      label: node.label,
      hint: labelById.get(node.parent) ?? '',
    }))
  const edgeItems = edges
    .filter((edge) => edge.type !== '子节点' && !edge.hierarchy && edge.type?.toLowerCase().includes(q))
    .map((edge) => ({
      kind: 'edge',
      id: edge.id,
      label: `${labelById.get(edge.source) ?? edge.source} → ${labelById.get(edge.target) ?? edge.target}`,
      hint: edge.type,
    }))

  const all = [...nodeItems, ...edgeItems]
  return { items: all.slice(0, limit), total: all.length }
}

/** 工具栏搜索框下方的结果列表（combobox + listbox）。 */
export class SearchPanel {
  constructor({ input, list, getGraph, onPick }) {
    this.input = input
    this.list = list
    this.getGraph = getGraph
    this.onPick = onPick
    this.items = []
    this.activeIndex = -1

    input.addEventListener('focus', () => this.update(input.value))
    input.addEventListener('keydown', (event) => this._onKeyDown(event))
    list.addEventListener('click', (event) => {
      const option = event.target.closest('[data-index]')
      if (option) this._pick(Number(option.dataset.index))
    })
    document.addEventListener('pointerdown', (event) => {
      if (!list.contains(event.target) && event.target !== input) this.close()
    }, true)
  }

  update(query) {
    const { items, total } = buildSearchResults(query, this.getGraph())
    this.items = items
    this.activeIndex = -1
    this.list.replaceChildren()
    if (!String(query ?? '').trim()) {
      this.close()
      return
    }

    items.forEach((item, index) => {
      const option = document.createElement('li')
      option.id = `search-result-${index}`
      option.className = 'search-result'
      option.dataset.index = String(index)
      option.setAttribute('role', 'option')
      option.setAttribute('aria-selected', 'false')
      const label = document.createElement('span')
      label.className = 'search-result-label'
      label.textContent = item.label
      const hint = document.createElement('span')
      hint.className = 'search-result-hint'
      hint.textContent = item.hint
      option.append(label, hint)
      this.list.append(option)
    })
    if (total === 0 || total > items.length) {
      const note = document.createElement('li')
      note.className = 'search-result-note'
      note.setAttribute('role', 'presentation')
      note.textContent = total === 0 ? '没有匹配的节点或关系' : `还有 ${total - items.length} 项，请输入更多文字`
      this.list.append(note)
    }
    this.list.hidden = false
    this.input.setAttribute('aria-expanded', 'true')
    this.input.removeAttribute('aria-activedescendant')
  }

  close() {
    this.list.hidden = true
    this.input.setAttribute('aria-expanded', 'false')
    this.input.removeAttribute('aria-activedescendant')
  }

  _onKeyDown(event) {
    if (event.isComposing || event.keyCode === 229) return
    if (event.key === 'Tab') {
      this.close()
      return
    }
    if (this.list.hidden) return
    if (event.key === 'Escape') {
      event.preventDefault()
      this.close()
    } else if (event.key === 'Enter') {
      event.preventDefault()
      this._pick(Math.max(0, this.activeIndex))
    } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault()
      this._move(event.key === 'ArrowDown' ? 1 : -1)
    }
  }

  _move(step) {
    const count = this.items.length
    if (!count) return
    this.activeIndex = this.activeIndex < 0 && step < 0
      ? count - 1
      : (this.activeIndex + step + count) % count
    this.list.querySelectorAll('[data-index]').forEach((option, index) => {
      const active = index === this.activeIndex
      option.setAttribute('aria-selected', String(active))
      if (!active) return
      option.scrollIntoView({ block: 'nearest' })
      this.input.setAttribute('aria-activedescendant', option.id)
    })
  }

  _pick(index) {
    const item = this.items[index]
    if (!item) return
    this.close()
    this.onPick(item)
  }
}
