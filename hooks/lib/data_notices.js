







export const NOTICE_AT_PROMPT = true

const SHARING_BODY = 'Your workspace requires Share usage facts. IQ Code sends it usage numbers, never text, including daily totals when routing is off.'
const REFUSED_TAIL = ' Turn on Share usage facts in /iq Settings, or ask your admin.'
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December']

export const SHARING_TEXT = SHARING_BODY

export const SHARING_REFUSED_TEXT = SHARING_BODY + REFUSED_TAIL


export function dateText(iso) {
  const m = typeof iso === 'string' ? /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso) : null
  if (!m) return null
  const ms = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]))
  if (!Number.isFinite(ms) || new Date(ms).toISOString().slice(0, 10) !== iso) return null
  return MONTHS[Number(m[2]) - 1] + ' ' + Number(m[3]) + ', ' + m[1]
}

export function rankText(startsOn) {
  const date = dateText(startsOn)
  return date === null ? null : 'From ' + date + ', your workspace admins will see members ranked by days active. Never text.'
}


export function noticesFor(policy) {
  const out = []
  if (!policy || typeof policy !== 'object') return out
  if (policy.share_usage_facts === 'required' && Number.isSafeInteger(policy.policy_version) && policy.policy_version >= 0) {
    out.push({ id: 'sharing', key: policy.policy_version, text: SHARING_TEXT })
  }
  const startsOn = policy.ranks_notice && typeof policy.ranks_notice === 'object' ? policy.ranks_notice.starts_on : null
  const text = rankText(startsOn)
  if (text !== null) out.push({ id: 'ranks', key: startsOn, text })
  return out
}

export const EMPTY_SEEN = Object.freeze({ v: 1, sharing: null, ranks: null })


const cleanTag = (v) => (typeof v === 'string' && /^[0-9a-f]{16}$/.test(v) ? v : null)





export function parseSeen(text, keyTag = null) {
  const tag = cleanTag(keyTag)
  const tagged = (seen) => (tag === null ? seen : { ...seen, key: tag })
  try {
    if (typeof text !== 'string' || text.length > 2048) return tagged({ ...EMPTY_SEEN })
    const j = JSON.parse(text)
    if (!j || typeof j !== 'object' || Array.isArray(j) || j.v !== 1) return tagged({ ...EMPTY_SEEN })
    if (cleanTag(j.key) !== tag) return tagged({ ...EMPTY_SEEN })
    return tagged({ v: 1, sharing: Number.isSafeInteger(j.sharing) && j.sharing >= 0 ? j.sharing : null, ranks: dateText(j.ranks) === null ? null : j.ranks })
  } catch (_) { return tagged({ ...EMPTY_SEEN }) }
}

export const seenText = (seen) => JSON.stringify({ v: 1, sharing: seen.sharing ?? null, ranks: seen.ranks ?? null, ...(cleanTag(seen.key) === null ? {} : { key: seen.key }) }) + '\n'

export const unseen = (notices, seen) => notices.filter((n) => seen[n.id] !== n.key)

export function markSeen(seen, notices) {
  const next = { v: 1, sharing: seen.sharing ?? null, ranks: seen.ranks ?? null, ...(cleanTag(seen.key) === null ? {} : { key: seen.key }) }
  for (const n of notices) next[n.id] = n.key
  return next
}
