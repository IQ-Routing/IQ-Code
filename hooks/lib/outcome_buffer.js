import { canonicalModel, EFFORTS } from './models.js'










export const OUTCOME_VERSION = 1
export const MAX_BUFFERED = 256
export const MAX_AGE_MS = 24 * 3600 * 1000
export const MAX_SENT = 64
export const MAX_SENT_BYTES = 25000
export const MAX_REQUEST_TOKENS = 9900000000
const MAX_ENTRY_CALLS = 10000
const MAX_TOKENS = 2000000000
const MAX_WALL_MS = 86400000
const REF_MAX = 400



export function billingOf(setting, rateLimits) {
  if (setting === 'api' || setting === 'subscription') return setting
  if (!Array.isArray(rateLimits)) return 'unknown'
  return rateLimits.length > 0 ? 'subscription' : 'api'
}

export function randomUuid() {
  try {
    if (typeof globalThis.crypto?.randomUUID === 'function') { const id = globalThis.crypto.randomUUID(); return typeof id === 'string' && id.length === 36 ? id : null }
    if (typeof globalThis.crypto?.getRandomValues !== 'function') return null
    const b = globalThis.crypto.getRandomValues(new Uint8Array(16)); b[6] = (b[6] & 15) | 64; b[8] = (b[8] & 63) | 128
    const h = Array.from(b, (v) => v.toString(16).padStart(2, '0')).join('')
    return h.slice(0, 8) + '-' + h.slice(8, 12) + '-' + h.slice(12, 16) + '-' + h.slice(16, 20) + '-' + h.slice(20)
  } catch (_) { return null }
}

const count = (v) => Number.isSafeInteger(v) && v >= 0

function wireEntry(entry, nowMs) {
  const age = Math.round((nowMs - entry.startMs) / 1000)
  return { entry_id: entry.id, decision_ref: entry.ref, turn_kind: entry.kind, served: { model: entry.model, effort: entry.effort }, billing: entry.billing,
    calls: entry.calls, tokens: { input: entry.input, output: entry.output, thinking: entry.thinkingAll ? entry.thinking : null, cache_read: entry.cacheRead,
      cache_write_5m: entry.write5m, cache_write_1h: entry.write1h }, wall_ms: entry.wallMs,
    age_s: Number.isFinite(age) ? Math.max(0, age) : 0, cold_start: entry.cold, usage_status: entry.status }
}

const entryTokens = (e) => e.input + e.output + e.cacheRead + e.write5m + e.write1h



function factOf(call) {
  const m = call.measured && call.measured.usage
  if (!m || typeof m !== 'object') return null
  let complete = call.usageComplete !== false
  const take = (v) => { if (count(v)) return Math.min(v, MAX_TOKENS); complete = false; return 0 }
  const thinking = count(m.thinking) ? m.thinking : null
  const output = Math.min(MAX_TOKENS, take(m.output) + (thinking === null ? 0 : thinking))
  const model = canonicalModel(call.model)
  if (model === '' || model === 'unknown') complete = false
  const startMs = Number.isFinite(call.measureOptions?.startMs) ? call.measureOptions.startMs : call.nowMs
  const wall = Number.isFinite(call.nowMs) && Number.isFinite(startMs) ? Math.max(0, Math.min(MAX_WALL_MS, call.nowMs - startMs)) : 0
  return { model: model === '' ? 'unknown' : model, effort: typeof call.effort === 'string' && EFFORTS.includes(call.effort) ? call.effort : null,
    input: take(m.input), output, thinking: thinking === null ? null : Math.min(thinking, output), cacheRead: take(m.cache_read), write5m: take(m.cache_write_5m),
    write1h: take(m.cache_write_1h), startMs: Math.min(startMs, call.nowMs), wallMs: Math.round(wall), complete }
}

export function newOutcomeBuffer({ uuid = randomUuid } = {}) {
  let sessionRef = uuid()
  let entries = []
  let seen = new Set()
  let sources = new Set()
  let tracker = null
  let keyFp = null
  let notBefore = 0
  let sawRef = false
  let v2Only = false
  let notCollected = false

  function prune(nowMs) {
    entries = entries.filter((e) => nowMs - e.startMs <= MAX_AGE_MS)
    if (entries.length > MAX_BUFFERED) entries = entries.slice(entries.length - MAX_BUFFERED)
  }

  return {
    get ready() { return sessionRef !== null },
    get sessionRef() { return sessionRef },

    get sawRef() { return sawRef },

    get v2Only() { return v2Only },

    get notCollected() { return notCollected },
    get wantV3() { return sessionRef !== null && !v2Only && !notCollected },
    get size() { return entries.length },
    noteRef(ref) { if (typeof ref === 'string' && ref !== '' && ref.length <= REF_MAX) sawRef = true; return sawRef },
    noteAck(ack) { if (ack && ack.status === 'not_collected') { notCollected = true; sawRef = false; entries = [] } },
    setV2Only() { v2Only = true; sawRef = false; entries = [] },


    bindKey(fp, nowMs) {
      if (typeof fp !== 'string' || fp === '') return false
      if (keyFp !== null && keyFp !== fp) { entries = []; notBefore = nowMs; keyFp = fp; sawRef = false; return false }
      keyFp = fp
      return true
    },

    collect(track, calls, { nowMs, refOf = () => null, billing = 'unknown' } = {}) {
      if (sessionRef === null || !Array.isArray(calls) || !Number.isFinite(nowMs)) return 0
      if (track !== tracker) { tracker = track; seen = new Set(); sources = new Set() }
      const fresh = calls.filter((c) => c && typeof c.key === 'string' && !seen.has(c.key) && Number.isFinite(c.nowMs)).sort((a, b) => a.nowMs - b.nowMs)
      const groups = new Map()
      const order = []
      for (const call of fresh) {
        seen.add(call.key)
        const source = typeof call.source === 'string' ? call.source : call.agentId ? String(call.agentId) : 'main'
        const first = !sources.has(source)
        sources.add(source)
        if (!call.oc || call.oc.share !== true || call.nowMs < notBefore || nowMs - call.nowMs > MAX_AGE_MS) continue
        const fact = factOf(call)
        if (!fact) continue
        const kind = call.agentId ? 'subagent' : 'main'
        const ref = kind === 'main' ? refOf(call.rec) : null
        const cold = first || call.measureOptions?.switched === true
        const callBilling = call.oc.billing === 'subscription' || call.oc.billing === 'api' ? call.oc.billing : billing
        const groupKey = [kind, ref || '', fact.model, fact.effort || '', callBilling, cold ? 1 : 0].join('|')
        let g = groups.get(groupKey)
        if (!g || g.calls >= MAX_ENTRY_CALLS) {
          g = { id: uuid(), ref: typeof ref === 'string' && ref !== '' ? ref : null, kind, model: fact.model, effort: fact.effort, billing: callBilling, cold, calls: 0,
            input: 0, output: 0, thinking: 0, thinkingAll: true, cacheRead: 0, write5m: 0, write1h: 0, wallMs: 0, startMs: fact.startMs, status: 'complete' }
          if (g.id === null) return 0
          groups.set(groupKey, g)
          order.push(g)
        }
        g.calls += 1
        g.input = Math.min(MAX_TOKENS, g.input + fact.input)
        g.output = Math.min(MAX_TOKENS, g.output + fact.output)
        g.cacheRead = Math.min(MAX_TOKENS, g.cacheRead + fact.cacheRead)
        g.write5m = Math.min(MAX_TOKENS, g.write5m + fact.write5m)
        g.write1h = Math.min(MAX_TOKENS, g.write1h + fact.write1h)
        if (fact.thinking === null) g.thinkingAll = false
        else g.thinking = Math.min(MAX_TOKENS, g.thinking + fact.thinking)
        g.wallMs = Math.min(MAX_WALL_MS, g.wallMs + fact.wallMs)
        g.startMs = Math.min(g.startMs, fact.startMs)
        if (!fact.complete) g.status = 'incomplete'
      }
      for (const g of order) g.thinking = Math.min(g.thinking, g.output)
      const made = order.filter((g) => entryTokens(g) <= MAX_REQUEST_TOKENS)
      entries.push(...made)
      prune(nowMs)
      return made.length
    },

    batches(nowMs, max = 1) {
      prune(nowMs)
      const out = []
      let i = 0
      while (i < entries.length && out.length < max) {
        const wire = [], ids = []
        let bytes = 0, tokens = 0
        while (i < entries.length && wire.length < MAX_SENT) {
          const e = entries[i]
          const w = wireEntry(e, nowMs)
          const size = JSON.stringify(w).length + 1
          if (wire.length > 0 && (bytes + size > MAX_SENT_BYTES || tokens + entryTokens(e) > MAX_REQUEST_TOKENS)) break
          wire.push(w); ids.push(e.id); bytes += size; tokens += entryTokens(e); i += 1
        }
        out.push({ ids, last_outcome: { v: OUTCOME_VERSION, session_ref: sessionRef, entries: wire } })
      }
      return out
    },

    settle(ids) {
      const done = new Set(ids)
      entries = entries.filter((e) => !done.has(e.id))
    },
    clear() { entries = [] },


    restart() {
      sessionRef = uuid(); entries = []; seen = new Set(); sources = new Set(); tracker = null; sawRef = false; notCollected = false
    },
  }
}
