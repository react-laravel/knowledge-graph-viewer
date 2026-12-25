/**
 * 按用户保存尚未被服务器确认的图谱修改。
 * 每个图谱使用独立的键，避免多个标签页互相覆盖；存储不可用时静默降级。
 */
export class UnsyncedStorage {
  constructor(userId = '') {
    this.prefix = `kg-viewer-unsynced:${userId}:`
    this.versionsKey = `kg-viewer-synced:${userId}`
  }

  readAll() {
    const entries = new Map()
    try {
      for (let index = 0; index < localStorage.length; index += 1) {
        const key = localStorage.key(index)
        if (!key?.startsWith(this.prefix)) continue
        const entry = parse(localStorage.getItem(key))
        if (entry?.payload?.data) entries.set(key.slice(this.prefix.length), entry)
      }
    } catch {}
    return entries
  }

  write(graphId, entry) {
    try {
      localStorage.setItem(this.prefix + graphId, JSON.stringify(entry))
    } catch {}
  }

  /** 仅删除已确认的那一份；其他标签页可能已写入更新的修改。 */
  remove(graphId, entry) {
    try {
      const key = this.prefix + graphId
      if (!entry || localStorage.getItem(key) === JSON.stringify(entry)) localStorage.removeItem(key)
    } catch {}
  }

  /** 各图谱最近一次已知的服务器 updated_at，用于判断其他设备是否改过。 */
  readVersions() {
    try {
      return parse(localStorage.getItem(this.versionsKey)) ?? {}
    } catch {
      return {}
    }
  }

  writeVersions(versions) {
    try {
      localStorage.setItem(this.versionsKey, JSON.stringify(versions))
    } catch {}
  }
}

function parse(raw) {
  try {
    return raw ? JSON.parse(raw) : null
  } catch {
    return null
  }
}

/** 后端会去除首尾空格、把空字符串转为 null，JSON 列也不保证键序，比较前先归一化。 */
function normalize(value) {
  if (typeof value === 'string') return value.trim() || null
  if (Array.isArray(value)) return value.map(normalize)
  if (!value || typeof value !== 'object') return value ?? null
  const entries = Object.keys(value)
    .sort()
    .map((key) => [key, normalize(value[key])])
    .filter(([, item]) => item !== null)
  return entries.length ? Object.fromEntries(entries) : []
}

export function isSameGraph(a, b) {
  const pick = (graph) => JSON.stringify(normalize({
    name: graph.name,
    description: graph.description,
    data: { ...graph.data, nodes: graph.data?.nodes ?? [], edges: graph.data?.edges ?? [] },
  }))
  return pick(a) === pick(b)
}
