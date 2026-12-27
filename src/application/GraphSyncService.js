import { knowledgeApi } from '../api.js'
import { UnsyncedStorage, isSameGraph } from './unsyncedStorage.js'

const RETRY_BASE_MS = 5000
const RETRY_MAX_MS = 60000
const COPY_SUFFIX = '（本机未同步副本）'

/**
 * Coordinates remote graph loading, debounced saves and deletion tombstones.
 *
 * Every local change is first recorded as unsynced (in memory and in
 * localStorage) and only cleared after the server confirms it, so a failed
 * save or an early page close can never be overwritten by older server data.
 */
export class GraphSyncService {
  constructor(store, options = {}) {
    this.store = store
    this.api = options.api ?? knowledgeApi
    this.onCatalogChange = options.onCatalogChange ?? (() => {})
    this.storage = new UnsyncedStorage()

    this.graphList = []
    this.catalogLoaded = false
    this.loading = false
    // graphId -> { base, payload }，base 是修改所基于的服务器版本。
    this.unsynced = new Map()
    // graphId -> 服务器已确认内容的 JSON，用于跳过没有变化的保存。
    this.baselines = new Map()
    this.versions = {}
    this.failures = new Map()
    this.retryTimer = null
    this.retryCount = 0
    this.listeners = new Set()

    this.saveTimers = new Map()
    this.saveQueue = Promise.resolve()
    this.savePromise = null
    this.graphIdAliases = new Map()
    this.deletedGraphIds = new Set()
  }

  /** 未同步的修改按用户隔离，避免换账号后写入别人的图谱。 */
  setUser(userId) {
    this.storage = new UnsyncedStorage(userId)
    this.unsynced = this.storage.readAll()
    this.versions = this.storage.readVersions()
  }

  subscribe(listener) {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  /** @returns {'saved' | 'saving' | 'unsynced' | 'offline'} */
  getStatus() {
    if (this.failures.size) return 'unsynced'
    if (this.unsynced.size) return 'saving'
    return this.catalogLoaded ? 'saved' : 'offline'
  }

  needsLogin() {
    return [...this.failures.values()].some((error) => error?.status === 401)
  }

  /**
   * 载入服务器图谱，并保留本机未同步的修改。
   * @returns {Promise<string[]>} 因与服务器版本冲突而另存的副本名称
   */
  async loadGraphs() {
    try {
      this.graphList = await this.api.list()
    } catch (error) {
      this._useLocalCatalog(error)
      throw error
    }
    this.catalogLoaded = true

    const { localGraphs, copyNames } = this._reconcileUnsynced()
    const graphs = [
      ...this.graphList.map((graph) => ({
        id: String(graph.id),
        name: graph.name,
        description: graph.description,
        updatedAt: graph.updated_at,
      })),
      ...localGraphs,
    ]
    const dataMap = Object.fromEntries(
      this.graphList.map((graph) => [
        String(graph.id),
        {
          ...(graph.data ?? {}),
          nodes: (graph.data?.nodes ?? []).map((node) => ({ ...node })),
          edges: (graph.data?.edges ?? []).map((edge) => ({ ...edge })),
        },
      ])
    )
    this.unsynced.forEach(({ payload }, id) => {
      const graph = graphs.find((item) => item.id === id)
      if (graph) Object.assign(graph, { name: payload.name, description: payload.description })
      dataMap[id] = JSON.parse(JSON.stringify(payload.data))
    })

    const currentId = String(this.store.getCurrentGraphId())
    const selectedId = graphs.some((graph) => graph.id === currentId)
      ? currentId
      : String(graphs[0]?.id ?? currentId)

    // 载入本身不是修改，不应触发保存。
    this.loading = true
    try {
      this.store.loadFromData({ graphs, dataMap, currentGraphId: selectedId })
    } finally {
      this.loading = false
    }

    this.versions = Object.fromEntries(
      this.graphList.map((graph) => [String(graph.id), graph.updated_at])
    )
    this.storage.writeVersions(this.versions)
    this._captureBaselines()

    const loadedId = String(this.store.getCurrentGraphId())
    if (!this._isServerGraphId(loadedId) && !this.unsynced.has(loadedId)) this.scheduleSave(loadedId, this._exportStore())
    this.retryNow()
    return copyNames
  }

  scheduleSave(graphId, snapshot, delay = 1000) {
    if (this.loading) return
    const id = this._markUnsynced(graphId, snapshot)
    if (id === null) return

    clearTimeout(this.saveTimers.get(id))
    const timer = setTimeout(() => {
      this.saveTimers.delete(id)
      this._enqueueSave(id)
    }, delay)
    this.saveTimers.set(id, timer)
    this._emit()
  }

  saveNow(graphId = this.store.getCurrentGraphId(), snapshot = null) {
    this._markUnsynced(graphId, snapshot ?? this._exportStore())
    const id = this._resolveGraphId(graphId)
    this._cancelScheduledSave(id)
    if (!this.unsynced.has(id)) return Promise.resolve()
    this._emit()
    return this._enqueueSave(id)
  }

  /** 页面隐藏或关闭前，立即发出仍在等待防抖的保存。 */
  flush() {
    ;[...this.saveTimers.keys()].forEach((id) => {
      this._cancelScheduledSave(id)
      this._enqueueSave(id)
    })
  }

  /** 立即重试所有未同步的修改（网络恢复、回到页面或用户点击）。 */
  retryNow() {
    this.retryCount = 0
    this._retryAll()
  }

  async deleteGraph(graphId) {
    const id = String(graphId)
    const resolvedId = this._resolveGraphId(id)
    this.deletedGraphIds.add(id)
    this.deletedGraphIds.add(resolvedId)
    this._cancelScheduledSave(id)
    if (resolvedId !== id) this._cancelScheduledSave(resolvedId)

    if (this._isServerGraphId(resolvedId)) {
      try {
        await this.api.delete(Number(resolvedId))
      } catch (error) {
        // 404 means the graph is already absent remotely. Other failures must
        // restore saving instead of leaving a permanent deletion tombstone.
        if (error?.status !== 404) {
          this.deletedGraphIds.delete(id)
          this.deletedGraphIds.delete(resolvedId)
          this.scheduleSave(id, this._exportStore(), 0)
          throw error
        }
      }
    }

    // 远程确认删除后才丢弃未同步的修改。
    this._discardUnsynced(id)
    this._discardUnsynced(resolvedId)
    this._emit()

    this.graphList = this.graphList.filter((graph) => {
      const candidateId = String(graph.id)
      return candidateId !== id && candidateId !== resolvedId
    })
    this.onCatalogChange()
    return resolvedId
  }

  _resolveGraphId(graphId) {
    let current = String(graphId)
    const visited = new Set()
    while (this.graphIdAliases.has(current) && !visited.has(current)) {
      visited.add(current)
      current = this.graphIdAliases.get(current)
    }
    return current
  }

  _isServerGraphId(graphId) {
    return /^\d+$/.test(String(graphId))
  }

  _cancelScheduledSave(graphId) {
    const id = String(graphId)
    clearTimeout(this.saveTimers.get(id))
    this.saveTimers.delete(id)
  }

  _exportStore() {
    return this.store.exportPersistedData?.() ?? this.store.exportData()
  }

  _emit() {
    this.listeners.forEach((listener) => listener())
  }

  _extractPayload(graphId, snapshot) {
    const id = String(graphId)
    const resolvedId = this._resolveGraphId(id)
    const data = snapshot.dataMap[id] ?? snapshot.dataMap[resolvedId]
    if (!data) return null
    const meta = snapshot.graphs.find((graph) => String(graph.id) === id)
      ?? snapshot.graphs.find((graph) => String(graph.id) === resolvedId)
    const apiGraph = this.graphList.find((graph) => String(graph.id) === resolvedId)
    return {
      name: meta?.name || apiGraph?.name || '未命名图谱',
      description: meta?.description ?? apiGraph?.description ?? '',
      data,
    }
  }

  /** 内容有变化时记录为未同步，返回图谱 ID；没有变化则返回 null。 */
  _markUnsynced(graphId, snapshot) {
    const id = this._resolveGraphId(graphId)
    if (this.deletedGraphIds.has(String(graphId)) || this.deletedGraphIds.has(id)) return null
    const payload = this._extractPayload(graphId, snapshot)
    if (!payload) return null

    const json = JSON.stringify(payload)
    const previous = this.unsynced.get(id)
    if (!previous && this.baselines.get(id) === json) return null
    if (previous && JSON.stringify(previous.payload) === json) return id
    const entry = {
      base: previous ? previous.base : this.versions[id] ?? null,
      payload: JSON.parse(json),
    }
    this.unsynced.set(id, entry)
    this.storage.write(id, entry)
    return id
  }

  _discardUnsynced(id) {
    this.unsynced.delete(id)
    this.failures.delete(id)
    this.storage.remove(id)
  }

  _captureBaselines() {
    const snapshot = this._exportStore()
    snapshot.graphs.forEach((graph) => {
      const id = String(graph.id)
      if (!this._isServerGraphId(id) || this.unsynced.has(id)) return
      this.baselines.set(id, JSON.stringify(this._extractPayload(id, snapshot)))
    })
  }

  _useLocalCatalog(error) {
    this.catalogLoaded = false
    this._captureBaselines()
    this.unsynced.forEach((_entry, id) => this.failures.set(id, error))
    this._scheduleRetry()
    this._emit()
  }

  /** 对照服务器列表处理未同步的修改；两边都改过时保留服务器版本并另存副本。 */
  _reconcileUnsynced() {
    const localGraphs = []
    const copyNames = []
    const pending = new Map([...this.storage.readAll(), ...this.unsynced])
    this.unsynced = new Map()

    pending.forEach((entry, id) => {
      const { payload, base } = entry
      const isServerId = this._isServerGraphId(id)
      const remote = this.graphList.find((graph) => String(graph.id) === id)
      const alreadySaved = remote
        ? isSameGraph(remote, payload)
        : !isServerId && this.graphList.some((graph) => isSameGraph(graph, payload))
      if (alreadySaved) {
        this._cancelScheduledSave(id)
        this._discardUnsynced(id)
        return
      }

      if (remote && base != null && base === remote.updated_at) {
        this.unsynced.set(id, entry)
        return
      }

      let localId = id
      let localEntry = entry
      if (isServerId) {
        // 图谱已在别处修改或删除：本机内容作为新图谱保留，不覆盖服务器。
        localId = `g_copy_${id}_${Date.now()}`
        localEntry = {
          base: null,
          payload: { ...payload, name: payload.name.slice(0, 100 - COPY_SUFFIX.length) + COPY_SUFFIX },
        }
        // 先写入副本再移除原记录，中途关闭页面也不会丢失。
        this.storage.write(localId, localEntry)
        this._cancelScheduledSave(id)
        this._discardUnsynced(id)
        copyNames.push(localEntry.payload.name)
      }
      this.unsynced.set(localId, localEntry)
      localGraphs.push({
        id: localId,
        name: localEntry.payload.name,
        description: localEntry.payload.description,
        updatedAt: new Date().toISOString(),
      })
    })
    return { localGraphs, copyNames }
  }

  _retryAll() {
    clearTimeout(this.retryTimer)
    this.retryTimer = null
    this.failures.clear()
    this.unsynced.forEach((_entry, id) => {
      if (!this.saveTimers.has(id)) this._enqueueSave(id)
    })
    this._emit()
  }

  _scheduleRetry() {
    if (this.retryTimer || !this.failures.size) return
    const delay = Math.min(RETRY_MAX_MS, RETRY_BASE_MS * 2 ** this.retryCount)
    this.retryCount += 1
    this.retryTimer = setTimeout(() => this._retryAll(), delay)
  }

  _enqueueSave(graphId) {
    const task = this.saveQueue.then(() => this._performSave(graphId))
    this.saveQueue = task.catch(() => {})
    this.savePromise = task
    task.finally(() => {
      if (this.savePromise === task) this.savePromise = null
    })
    return task
  }

  async _performSave(graphId) {
    const id = this._resolveGraphId(graphId)
    if (this.deletedGraphIds.has(id)) return
    const entry = this.unsynced.get(id)
    if (!entry) return

    try {
      // A numeric ID always belongs to a server graph, even if the list request
      // failed and the local catalog is empty. Updating avoids duplicate POSTs.
      if (this._isServerGraphId(id)) {
        const updated = await this.api.update(Number(id), entry.payload)
        if (this.deletedGraphIds.has(id)) return
        const apiGraph = this.graphList.find((graph) => String(graph.id) === id)
        if (apiGraph) Object.assign(apiGraph, updated)
        this._confirmSaved(id, id, entry, updated?.updated_at)
      } else {
        await this._createRemote(id, entry)
      }
      this.failures.delete(id)
      if (!this.failures.size) this.retryCount = 0
    } catch (error) {
      if (this.deletedGraphIds.has(id)) return
      // 修改仍保存在本机。参数、权限类错误自动重试没有意义，等待下次修改或手动重试。
      this.failures.set(id, error)
      const status = error?.status
      if (!status || status >= 500 || status === 408 || status === 429) this._scheduleRetry()
    }
    this._emit()
  }

  async _createRemote(id, entry) {
    const { name, description, data } = entry.payload
    const created = await this.api.create(name, description, data)
    if (created?.id == null) throw new Error('创建图谱后未返回 ID')

    // A graph can be removed while its POST is in flight. Remove the remote
    // record too instead of resurrecting it in the local catalog.
    if (this.deletedGraphIds.has(id)) {
      try {
        await this.api.delete(Number(created.id))
      } catch {}
      return
    }

    const createdId = String(created.id)
    this.graphIdAliases.set(id, createdId)
    this.graphList.unshift(created)
    this._confirmSaved(id, createdId, entry, created.updated_at)
    if (this.store.getGraphs().some((graph) => graph.id === id)) {
      this.store.replaceGraphId(id, createdId, {
        name: created.name,
        description: created.description ?? description,
        updatedAt: created.updated_at,
      })
      this.onCatalogChange()
    }
  }

  /** 服务器已确认 entry；若期间又有新修改，则保留新修改并更新其基准版本。 */
  _confirmSaved(id, serverId, entry, version) {
    this.baselines.set(serverId, JSON.stringify(entry.payload))
    if (version) {
      this.versions[serverId] = version
      this.storage.writeVersions(this.versions)
    }

    const latest = this.unsynced.get(id)
    this.unsynced.delete(id)
    if (latest && latest !== entry) {
      const next = { ...latest, base: version ?? null }
      this.unsynced.set(serverId, next)
      this.storage.write(serverId, next)
      if (id !== serverId) this.storage.remove(id, latest)
    } else {
      this.storage.remove(id, entry)
    }
  }
}
