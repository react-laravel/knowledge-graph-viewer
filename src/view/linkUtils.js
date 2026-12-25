export function normalizeHttpUrl(value) {
  const raw = String(value ?? '').trim()
  if (!raw) return ''
  const candidate = /^[a-z][a-z\d+.-]*:/i.test(raw) ? raw : `https://${raw}`
  try {
    const parsed = new URL(candidate)
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null
    return parsed.href
  } catch {
    return null
  }
}

/** 仅当整个节点名称就是 http(s) 链接时返回可跳转地址，否则返回 null */
export function getLabelUrl(label) {
  const raw = String(label ?? '').trim()
  return /^https?:\/\/\S+$/i.test(raw) ? normalizeHttpUrl(raw) : null
}

/** 节点名称中的链接优先，其次是详情里的第一个有效链接 */
export function getNodeUrl(node) {
  const links = Array.isArray(node?.links) ? node.links : []
  return [getLabelUrl(node?.label), ...links.map((link) => normalizeHttpUrl(link?.url)), normalizeHttpUrl(node?.url)]
    .find(Boolean) ?? null
}
