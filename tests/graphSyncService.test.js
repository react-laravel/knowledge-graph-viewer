import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { GraphSyncService } from '../src/application/GraphSyncService.js'

function createStore(initial = {}) {
  const state = {
    graphs: initial.graphs ?? [],
    currentGraphId: initial.currentGraphId ?? initial.graphs?.[0]?.id ?? 'local-1',
    dataMap: initial.dataMap ?? {},
  }

  return {
    state,
    loadFromData: vi.fn((data) => Object.assign(state, data)),
    getCurrentGraphId: vi.fn(() => state.currentGraphId),
    getGraphs: vi.fn(() => state.graphs),
    replaceGraphId: vi.fn((oldId, newId, metadata) => {
      state.graphs = state.graphs.map((graph) => (
        graph.id === oldId ? { ...graph, ...metadata, id: newId } : graph
      ))
      state.dataMap[newId] = state.dataMap[oldId]
      delete state.dataMap[oldId]
      if (state.currentGraphId === oldId) state.currentGraphId = newId
    }),
    exportPersistedData: vi.fn(() => ({
      graphs: state.graphs,
      currentGraphId: state.currentGraphId,
      dataMap: state.dataMap,
    })),
    exportData: vi.fn(() => ({
      graphs: state.graphs,
      currentGraphId: state.currentGraphId,
      dataMap: state.dataMap,
    })),
  }
}

function createApi(overrides = {}) {
  return {
    list: vi.fn(async () => []),
    create: vi.fn(async () => ({ id: 101, name: '新图谱', data: {} })),
    update: vi.fn(async (_id, payload) => payload),
    delete: vi.fn(async () => ({})),
    ...overrides,
  }
}

describe('GraphSyncService', () => {
  it('loads and clones server graph collections before handing them to the store', async () => {
    const remoteGraph = {
      id: 8,
      name: '技术',
      description: '示例',
      updated_at: '2026-07-31T00:00:00Z',
      data: {
        nodes: [{ id: 'root', label: '技术' }],
        edges: [{ id: 'e1', source: 'root', target: 'child' }],
      },
    }
    const store = createStore()
    const service = new GraphSyncService(store, {
      api: createApi({ list: vi.fn(async () => [remoteGraph]) }),
    })

    await service.loadGraphs()

    expect(store.loadFromData).toHaveBeenCalledOnce()
    const payload = store.loadFromData.mock.calls[0][0]
    expect(payload.currentGraphId).toBe('8')
    expect(payload.dataMap['8'].nodes).toEqual(remoteGraph.data.nodes)
    expect(payload.dataMap['8'].nodes).not.toBe(remoteGraph.data.nodes)
    expect(payload.dataMap['8'].edges).not.toBe(remoteGraph.data.edges)
  })

  it('preserves the selected graph when refreshing a reordered server catalog', async () => {
    const store = createStore({
      graphs: [{ id: '8', name: '选中图谱' }, { id: '9', name: '另一图谱' }],
      currentGraphId: '8',
    })
    const service = new GraphSyncService(store, {
      api: createApi({ list: vi.fn(async () => [{ id: 9, name: '另一图谱' }, { id: 8, name: '选中图谱' }]) }),
    })

    await service.loadGraphs()

    expect(store.loadFromData.mock.calls[0][0].currentGraphId).toBe('8')
    expect(store.getCurrentGraphId()).toBe('8')
  })

  it('selects the first remote graph when the previous selection no longer exists', async () => {
    const store = createStore({ currentGraphId: 'removed' })
    const service = new GraphSyncService(store, {
      api: createApi({ list: vi.fn(async () => [{ id: 9, name: '首个' }, { id: 8, name: '另一个' }]) }),
    })

    await service.loadGraphs()

    expect(store.loadFromData.mock.calls[0][0].currentGraphId).toBe('9')
    expect(store.getCurrentGraphId()).toBe('9')
  })

  it('updates numeric graph IDs even when the remote catalog was unavailable', async () => {
    const store = createStore({
      graphs: [{ id: '42', name: '技术', description: '' }],
      currentGraphId: '42',
      dataMap: { 42: { nodes: [{ id: 'root' }], edges: [] } },
    })
    const api = createApi()
    const service = new GraphSyncService(store, { api })

    await service.saveNow('42')

    expect(api.update).toHaveBeenCalledWith(42, {
      name: '技术',
      description: '',
      data: store.state.dataMap['42'],
    })
    expect(api.create).not.toHaveBeenCalled()
  })

  it('replaces a temporary graph ID after the first successful create', async () => {
    const store = createStore({
      graphs: [{ id: 'local-1', name: '技术', description: '' }],
      currentGraphId: 'local-1',
      dataMap: { 'local-1': { nodes: [{ id: 'root' }], edges: [] } },
    })
    const onCatalogChange = vi.fn()
    const api = createApi({
      create: vi.fn(async () => ({
        id: 77,
        name: '技术',
        description: '',
        updated_at: '2026-07-31T00:00:00Z',
      })),
    })
    const service = new GraphSyncService(store, { api, onCatalogChange })

    await service.saveNow('local-1')

    expect(store.replaceGraphId).toHaveBeenCalledWith('local-1', '77', {
      name: '技术',
      description: '',
      updatedAt: '2026-07-31T00:00:00Z',
    })
    expect(onCatalogChange).toHaveBeenCalledOnce()
  })

  it('does not resurrect a temporary graph deleted while its create is in flight', async () => {
    let finishCreate
    const createPromise = new Promise((resolve) => {
      finishCreate = resolve
    })
    const store = createStore({
      graphs: [{ id: 'local-1', name: '技术', description: '' }],
      currentGraphId: 'local-1',
      dataMap: { 'local-1': { nodes: [{ id: 'root' }], edges: [] } },
    })
    const api = createApi({ create: vi.fn(() => createPromise) })
    const service = new GraphSyncService(store, { api })

    const saving = service.saveNow('local-1')
    await Promise.resolve()
    await service.deleteGraph('local-1')
    finishCreate({ id: 88, name: '技术', description: '' })
    await saving

    expect(api.delete).toHaveBeenCalledWith(88)
    expect(store.replaceGraphId).not.toHaveBeenCalled()
  })

  it('restores saving when a remote deletion fails', async () => {
    vi.useFakeTimers()
    const error = Object.assign(new Error('服务不可用'), { status: 503 })
    const store = createStore({
      graphs: [{ id: '9', name: '技术', description: '' }],
      currentGraphId: '9',
      dataMap: { 9: { nodes: [{ id: 'root' }], edges: [] } },
    })
    const service = new GraphSyncService(store, {
      api: createApi({ delete: vi.fn(async () => { throw error }) }),
    })

    await expect(service.deleteGraph('9')).rejects.toBe(error)

    expect(service.deletedGraphIds.has('9')).toBe(false)
    expect(service.saveTimers.has('9')).toBe(true)
    vi.clearAllTimers()
    vi.useRealTimers()
  })

  it('deletes and returns the resolved server ID when called with a stale temporary ID', async () => {
    const store = createStore({
      graphs: [{ id: 'local-1', name: '技术', description: '' }],
      currentGraphId: 'local-1',
      dataMap: { 'local-1': { nodes: [{ id: 'root' }], edges: [] } },
    })
    const api = createApi({
      create: vi.fn(async () => ({ id: 99, name: '技术', description: '' })),
    })
    const service = new GraphSyncService(store, { api })

    await service.saveNow('local-1')
    const resolvedId = await service.deleteGraph('local-1')

    expect(resolvedId).toBe('99')
    expect(api.delete).toHaveBeenCalledWith(99)
  })
})

describe('GraphSyncService 未同步修改', () => {
  const server = (label, updatedAt, extra = {}) => ({
    id: 7,
    name: '技术',
    description: null,
    updated_at: updatedAt,
    data: { nodes: [{ id: 'a', label, group: null }], edges: [] },
    ...extra,
  })
  const labelOf = (store, id = '7') => store.state.dataMap[id].nodes[0].label

  function edit(store, service, label, id = '7') {
    store.state.dataMap = { ...store.state.dataMap, [id]: { nodes: [{ id: 'a', label, group: '' }], edges: [] } }
    service.scheduleSave(id, store.exportPersistedData())
  }

  function setup(api, userId = 1) {
    const store = createStore()
    const service = new GraphSyncService(store, { api })
    service.setUser(userId)
    return { store, service }
  }

  beforeEach(() => {
    vi.useFakeTimers()
    const items = new Map()
    vi.stubGlobal('localStorage', {
      get length() { return items.size },
      key: (index) => [...items.keys()][index] ?? null,
      getItem: (key) => items.get(key) ?? null,
      setItem: (key, value) => items.set(key, String(value)),
      removeItem: (key) => items.delete(key),
    })
  })

  afterEach(() => {
    vi.clearAllTimers()
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  const failing = (status) => vi.fn(async () => { throw Object.assign(new Error('失败'), { status }) })

  it('保存失败后重新载入应保留本机修改并再次保存', async () => {
    const first = setup(createApi({ list: vi.fn(async () => [server('旧', 'v1')]), update: failing(500) }))
    await first.service.loadGraphs()
    edit(first.store, first.service, '新')
    await vi.advanceTimersByTimeAsync(1000)
    expect(first.service.getStatus()).toBe('unsynced')

    const api = createApi({ list: vi.fn(async () => [server('旧', 'v1')]) })
    const second = setup(api)
    expect(await second.service.loadGraphs()).toEqual([])
    expect(labelOf(second.store)).toBe('新')
    await second.service.saveQueue
    expect(api.update.mock.calls[0][1].data.nodes[0].label).toBe('新')
    expect(second.service.getStatus()).toBe('saved')
    expect(second.service.storage.readAll().size).toBe(0)
  })

  it('防抖期间关闭页面也应保留修改，flush 会立即发出保存', async () => {
    const api = createApi({ list: vi.fn(async () => [server('旧', 'v1')]) })
    const { store, service } = setup(api)
    await service.loadGraphs()
    edit(store, service, '新')
    expect(service.storage.readAll().get('7').payload.data.nodes[0].label).toBe('新')
    expect(api.update).not.toHaveBeenCalled()
    service.flush()
    await service.saveQueue
    expect(api.update).toHaveBeenCalledOnce()
  })

  it('服务器版本已变化时保留服务器内容，并把本机修改另存为新图谱', async () => {
    const first = setup(createApi({ list: vi.fn(async () => [server('旧', 'v1')]), update: failing(500) }))
    await first.service.loadGraphs()
    edit(first.store, first.service, '本机')

    const api = createApi({ list: vi.fn(async () => [server('别处', 'v2')]) })
    const { store, service } = setup(api)
    const names = await service.loadGraphs()
    expect(names).toEqual(['技术（本机未同步副本）'])
    expect(labelOf(store)).toBe('别处')
    await service.saveQueue
    expect(api.update).not.toHaveBeenCalled()
    expect(api.create).toHaveBeenCalledOnce()
    expect(api.create.mock.calls[0][0]).toBe('技术（本机未同步副本）')
    expect(api.create.mock.calls[0][2].nodes[0].label).toBe('本机')
  })

  it('保存已到达服务器但未收到响应时，不应误判为冲突', async () => {
    const first = setup(createApi({ list: vi.fn(async () => [server('旧', 'v1')]) }))
    await first.service.loadGraphs()
    edit(first.store, first.service, '新')

    const api = createApi({ list: vi.fn(async () => [server('新', 'v2')]) })
    const { store, service } = setup(api)
    expect(await service.loadGraphs()).toEqual([])
    await service.saveQueue
    expect(store.state.graphs).toHaveLength(1)
    expect(api.update).not.toHaveBeenCalled()
    expect(service.getStatus()).toBe('saved')
  })

  it('网络错误自动重试，参数错误只在手动重试时再发', async () => {
    const api = createApi({ list: vi.fn(async () => [server('旧', 'v1')]), update: failing(undefined) })
    const { store, service } = setup(api)
    await service.loadGraphs()
    edit(store, service, '新')
    await vi.advanceTimersByTimeAsync(1000)
    expect(api.update).toHaveBeenCalledTimes(1)
    api.update = failing(422)
    await vi.advanceTimersByTimeAsync(5000)
    expect(api.update).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(600000)
    expect(api.update).toHaveBeenCalledTimes(1)
    expect(service.getStatus()).toBe('unsynced')
    api.update = vi.fn(async () => ({ updated_at: 'v2' }))
    service.retryNow()
    await service.saveQueue
    expect(service.getStatus()).toBe('saved')
  })

  it('保存进行中的新修改不会被旧响应清除', async () => {
    let finish
    const api = createApi({
      list: vi.fn(async () => [server('旧', 'v1')]),
      update: vi.fn(() => new Promise((resolve) => { finish = resolve })),
    })
    const { store, service } = setup(api)
    await service.loadGraphs()
    edit(store, service, '一')
    await vi.advanceTimersByTimeAsync(1000)
    edit(store, service, '二')
    finish({ updated_at: 'v2' })
    await service.saveQueue
    expect(service.getStatus()).toBe('saving')
    expect(service.storage.readAll().get('7')).toMatchObject({ base: 'v2' })
    await vi.advanceTimersByTimeAsync(1000)
    expect(api.update.mock.calls[1][1].data.nodes[0].label).toBe('二')
  })

  it('没有变化时不重复保存，且不同用户的修改互相隔离', async () => {
    const api = createApi({ list: vi.fn(async () => [server('旧', 'v1')]) })
    const { store, service } = setup(api)
    await service.loadGraphs()
    await service.saveNow('7')
    expect(api.update).not.toHaveBeenCalled()
    edit(store, service, '新')

    const other = setup(createApi({ list: vi.fn(async () => []) }), 2)
    expect(other.service.unsynced.size).toBe(0)
  })
})
