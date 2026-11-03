


import { baseUrl, CLIENT_NAME } from './iq_client.js'
import { VERSION } from './pins.js'
import { dailyTotalsAllowed } from './state.js'

export const REPORT_SCHEMA_VERSION = 2
export const USAGE_REPORT_INTERVAL_MS = 60000
export const USAGE_REPORT_TIMEOUT_MS = 1500
export const REPORT_CLIENT_VERSIONS = Object.freeze(['1.1.0', VERSION])
export const REPORT_MODELS = Object.freeze(['claude-fable-5', 'claude-fable-5-1', 'claude-haiku-4-5', 'claude-haiku-5-5', 'claude-mythos-5', 'claude-mythos-5-1', 'claude-opus-4-8', 'claude-opus-5', 'claude-opus-5-5', 'claude-sonnet-5', 'claude-sonnet-5-5', 'unknown'])
const MODEL_SET = new Set(REPORT_MODELS)

export const REPORT_MODEL_ALIASES = Object.freeze(Object.fromEntries(REPORT_MODELS.filter((m) => m !== 'unknown').flatMap((m) => [[m, m], ['anthropic/' + m, m]]).concat([['claude-haiku-4-5-20251001', 'claude-haiku-4-5'], ['unknown', 'unknown']])))
export const normalizeReportModel = (model) => typeof model === 'string' && Object.hasOwn(REPORT_MODEL_ALIASES, model) ? REPORT_MODEL_ALIASES[model] : 'unknown'
const MAX_COUNT = 2147483647
const MAX_TOKENS = Number.MAX_SAFE_INTEGER
const DAY_MS = 86400000

const ENVELOPE_KEYS = ['schema_version', 'client_version', 'reporting_run_id', 'sequence', 'usage_day', 'final', 'rows']
const ROW_KEYS = ['model', 'plan_type', 'plan_type_overridden', 'calls', 'routed_calls', 'input_tokens', 'output_tokens', 'cache_read_tokens', 'cache_write_tokens', 'usage_status']
const TOKEN_KEYS = ['input_tokens', 'output_tokens', 'cache_read_tokens', 'cache_write_tokens']
const UUID4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
const exact = (o, keys) => o !== null && typeof o === 'object' && !Array.isArray(o) && Object.keys(o).length === keys.length && keys.every((k) => Object.hasOwn(o, k))
const integer = (v, max) => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0 && v <= max
const finite = (v) => typeof v === 'number' && Number.isFinite(v)
const utcDay = (ms) => new Date(ms).toISOString().slice(0, 10)
const validDay = (day, time) => typeof day === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(day) && (day === utcDay(time) || day === utcDay(time - DAY_MS))
const rowIdentity = (r) => r.model + '\u0000' + r.plan_type + '\u0000' + (r.plan_type_overridden ? '1' : '0')
const versionLabel = (v) => typeof v === 'string' && /^[A-Za-z0-9][A-Za-z0-9._-]{0,31}$/.test(v)


export function validateUsageReport(body, { now = Date.now(), clientVersion = VERSION } = {}) {
  const time = typeof now === 'function' ? now() : now
  if (!finite(time) || !exact(body, ENVELOPE_KEYS) || body.schema_version !== REPORT_SCHEMA_VERSION || !versionLabel(body.client_version) || !REPORT_CLIENT_VERSIONS.includes(body.client_version) || body.client_version !== clientVersion) return false
  if (typeof body.reporting_run_id !== 'string' || !UUID4.test(body.reporting_run_id) || !integer(body.sequence, MAX_COUNT) || body.sequence === 0 || !validDay(body.usage_day, time) || typeof body.final !== 'boolean' || !Array.isArray(body.rows) || body.rows.length < 1 || body.rows.length > 64) return false
  let previous = null
  let calls = 0n; let routed = 0n
  const tokens = TOKEN_KEYS.map(() => 0n)
  for (const r of body.rows) {
    if (!exact(r, ROW_KEYS) || !['api', 'subscription', 'unknown'].includes(r.plan_type) || typeof r.plan_type_overridden !== 'boolean' || !MODEL_SET.has(r.model) || !['complete', 'incomplete'].includes(r.usage_status)) return false
    const identity = rowIdentity(r)
    if (previous !== null && identity <= previous) return false
    previous = identity
    if (!integer(r.calls, MAX_COUNT) || r.calls < 1 || !integer(r.routed_calls, MAX_COUNT) || r.routed_calls > r.calls || !TOKEN_KEYS.every((k) => integer(r[k], MAX_TOKENS))) return false

    if (r.model === 'unknown' && r.usage_status !== 'incomplete') return false
    calls += BigInt(r.calls); routed += BigInt(r.routed_calls)
    TOKEN_KEYS.forEach((k, i) => { tokens[i] += BigInt(r[k]) })
  }
  if (calls > BigInt(MAX_COUNT) || routed > BigInt(MAX_COUNT) || tokens.some((v) => v > BigInt(MAX_TOKENS))) return false

  return JSON.stringify(body).length <= 32768
}

function randomUuid() {
  try {
    if (typeof globalThis.crypto?.randomUUID === 'function') { const id = globalThis.crypto.randomUUID(); return UUID4.test(id) ? id : null }
    if (typeof globalThis.crypto?.getRandomValues !== 'function') return null
    const b = globalThis.crypto.getRandomValues(new Uint8Array(16)); b[6] = (b[6] & 15) | 64; b[8] = (b[8] & 63) | 128
    const h = Array.from(b, (v) => v.toString(16).padStart(2, '0')).join('')
    return h.slice(0, 8) + '-' + h.slice(8, 12) + '-' + h.slice(12, 16) + '-' + h.slice(16, 20) + '-' + h.slice(20)
  } catch (_) { return null }
}



const FACT_KEYS = new Set(['planType', 'overridden', 'model', 'inputTokens', 'outputTokens', 'cacheReadTokens', 'cacheWriteTokens', 'complete', 'routed', 'completedAt', 'calls'])
const UNUSED_FACT_KEYS = new Set(['actualUsd', 'savedUsd', 'weeklyWindow', 'weeklyCapacityUsd', 'billingMode', 'planCalls', 'creditCalls', 'promptsSkippedNoUsage', 'familiesExhaustedCount', 'estSavedCreditUsd'])
function numericFact(f, time) {
  if (!f || typeof f !== 'object' || Array.isArray(f) || Object.keys(f).some((k) => !FACT_KEYS.has(k) && !UNUSED_FACT_KEYS.has(k)) || !['api', 'subscription', 'unknown'].includes(f.planType) || typeof f.overridden !== 'boolean' || typeof f.complete !== 'boolean' || typeof f.routed !== 'boolean') return null
  const completedAt = f.completedAt === undefined ? time : f.completedAt
  if (!finite(completedAt) || !validDay(utcDay(completedAt), time) || completedAt > time) return null
  const buckets = [f.inputTokens, f.outputTokens, f.cacheReadTokens, f.cacheWriteTokens]
  if (!buckets.every((v) => integer(v, MAX_TOKENS))) return null

  if (f.calls !== undefined && f.calls !== 1) return null
  const model = normalizeReportModel(f.model)
  return { model, planType: f.planType, overridden: f.overridden, complete: f.complete && model !== 'unknown', routed: f.routed, buckets, day: utcDay(completedAt) }
}






export function newUsageReportClient({ now = Date.now, later = (ms, fn) => { const timer = setTimeout(fn, ms); return { cancel: () => clearTimeout(timer) } }, fetch, eligibility, nonce, clientVersion = VERSION, allowed = dailyTotalsAllowed }) {
  const makeNonce = () => { const id = typeof nonce === 'function' ? nonce() : nonce; return id === undefined ? randomUuid() : typeof id === 'string' && UUID4.test(id) ? id : null }
  let runId = makeNonce()
  let alive = true; let active = false; let generation = 0; let sequence = 0; let busy = false; let lastSend = null
  let sessionBlocked = null; let cappedUntil = 0; let stopped = !runId || !REPORT_CLIENT_VERSIONS.includes(clientVersion)
  let context = null; let timer = null; let retry = null; let finalPending = false; let ended = false; let freshObservation = false
  let days = new Map(); let observationChain = Promise.resolve()
  const permitted = () => { try { return allowed() === true } catch (_) { return false } }
  const cancelTimer = () => { if (timer && typeof timer.cancel === 'function') timer.cancel(); timer = null }
  const invalidate = () => { generation += 1; active = false; freshObservation = false; cancelTimer(); retry = null; finalPending = false }
  const contextOf = (gate) => gate && typeof gate === 'object' ? { token: gate.context, key: gate.key, base: gate.base, dev: gate.dev === true } : null
  const sameContext = (a, b) => a === b || (!!a && !!b && a.token === b.token && a.key === b.key && a.base === b.base && a.dev === b.dev)
  function acceptContext(gate) {
    const next = contextOf(gate)
    if (!next) return
    if (context && !sameContext(context, next)) {
      invalidate(); days = new Map()

      runId = typeof nonce === 'function' || nonce === undefined ? makeNonce() : randomUuid()
      if (!runId) stopped = true
    }
    context = next
  }
  async function gate() {
    const gen = generation
    let result
    try { result = await eligibility() } catch (_) { result = false }
    if (!alive || generation !== gen) return null
    const eligible = (result === true || !!(result && typeof result === 'object' && result.eligible === true)) && permitted()
    if (!eligible) { invalidate(); return null }
    acceptContext(result)
    active = true
    return { value: result, generation }
  }
  function prune() {
    const time = now()
    for (const day of days.keys()) if (!validDay(day, time)) days.delete(day)
    if (retry && !validDay(retry.body.usage_day, time)) retry = null
  }
  function rowsOf(day) {
    return Array.from(day.rows.values()).map((r) => ({ model: r.model, plan_type: r.plan_type, plan_type_overridden: r.plan_type_overridden, calls: r.calls, routed_calls: r.routed_calls, input_tokens: r.tokens[0], output_tokens: r.tokens[1], cache_read_tokens: r.tokens[2], cache_write_tokens: r.tokens[3], usage_status: r.complete ? 'complete' : 'incomplete' }))
      .sort((a, b) => rowIdentity(a) < rowIdentity(b) ? -1 : rowIdentity(a) > rowIdentity(b) ? 1 : 0)
  }
  function bodyOf(dayName, final) {
    const day = days.get(dayName)
    if (!day || sequence >= MAX_COUNT) { stopped = true; invalidate(); return null }
    const body = { schema_version: REPORT_SCHEMA_VERSION, client_version: clientVersion, reporting_run_id: runId, sequence: sequence + 1, usage_day: dayName, final, rows: rowsOf(day) }
    if (!validateUsageReport(body, { now: now(), clientVersion })) { stopped = true; invalidate(); return null }
    return { body, text: JSON.stringify(body), revision: day.revision, retried: false }
  }
  const blocked = () => !alive || !active || !freshObservation || stopped || sessionBlocked !== null || now() < cappedUntil
  function dirtyDay() {

    return Array.from(days.keys()).sort().find((d) => days.get(d).revision > days.get(d).attempted)
  }
  function schedule() {
    cancelTimer(); prune()
    if (blocked() || busy || (!retry && !finalPending && !dirtyDay())) return
    const delay = finalPending && !retry ? 0 : lastSend === null ? 0 : Math.max(0, lastSend + USAGE_REPORT_INTERVAL_MS - now())
    const gen = generation
    timer = later(delay, () => { timer = null; if (alive && generation === gen) void send() })
  }
  async function send() {
    if (blocked() || busy) return false
    prune()
    if (!retry && !finalPending && !dirtyDay()) return false
    if ((!finalPending || retry) && lastSend !== null && now() - lastSend < USAGE_REPORT_INTERVAL_MS) { schedule(); return false }
    const checked = await gate()
    if (!checked || blocked() || busy || generation !== checked.generation) { schedule(); return false }
    const authorized = checked.value
    const url = baseUrl(authorized.base, authorized.dev === true)
    if (!url || typeof authorized.key !== 'string' || authorized.key.trim() === '') { invalidate(); return false }
    const dayName = retry ? retry.body.usage_day : finalPending ? Array.from(days.keys()).sort().reverse()[0] : dirtyDay()
    if (!dayName) { finalPending = false; return false }
    const attempt = retry || bodyOf(dayName, finalPending)
    if (!attempt) return false
    const isRetry = retry === attempt
    retry = null; finalPending = false
    if (!isRetry) sequence = attempt.body.sequence
    const day = days.get(dayName)
    if (day) day.attempted = Math.max(day.attempted, attempt.revision)
    busy = true; lastSend = now()
    const gen = generation
    let expired = false
    const deadlineTimer = later(USAGE_REPORT_TIMEOUT_MS, () => { expired = true })

    const headers = { 'content-type': 'application/json', accept: 'application/json', authorization: 'Bearer ' + authorized.key.trim(),
      'x-iq-data-features': 'on', 'x-iq-client': CLIENT_NAME + '/' + clientVersion }

    Promise.resolve().then(async () => {
      if (!alive || generation !== gen) return null
      const actualGate = await gate()
      if (!actualGate || !alive || generation !== gen || actualGate.generation !== gen || blocked()) return null
      const actual = actualGate.value
      if (typeof actual.key !== 'string' || actual.key.trim() === '' || baseUrl(actual.base, actual.dev === true) !== url) return null
      return fetch(url + '/iq-code/usage-reports', { method: 'POST', headers: { ...headers, authorization: 'Bearer ' + actual.key.trim() }, body: attempt.text })
    }).then((res) => {
      if (!alive || generation !== gen || !res) return

      if (res.status === 402 || res.status === 403 || res.status === 404) { sessionBlocked = res.status; invalidate(); return }
      if (res.status === 429) { cappedUntil = (Math.floor(now() / DAY_MS) + 1) * DAY_MS; invalidate(); return }

      if (res.status === 204) return
      if ((res.status >= 500 || res.status === 408) && !attempt.retried && validDay(attempt.body.usage_day, now())) retry = { ...attempt, retried: true }

      void expired
    }, () => {
      if (alive && generation === gen && !attempt.retried && validDay(attempt.body.usage_day, now())) retry = { ...attempt, retried: true }
    }).finally(() => {
      if (deadlineTimer && typeof deadlineTimer.cancel === 'function') deadlineTimer.cancel()
      busy = false
      if (alive) schedule()
    })
    return true
  }
  function commit(f) {
    let day = days.get(f.day)
    if (!day) { day = { rows: new Map(), revision: 0, attempted: 0 }; days.set(f.day, day) }
    const identity = rowIdentity({ model: f.model, plan_type: f.planType, plan_type_overridden: f.overridden })
    let r = day.rows.get(identity)
    if (!r) {
      if (day.rows.size >= 64) { stopped = true; invalidate(); return false }
      r = { model: f.model, plan_type: f.planType, plan_type_overridden: f.overridden, calls: 0, routed_calls: 0, tokens: [0, 0, 0, 0], complete: true }
      day.rows.set(identity, r)
    }
    r.calls += 1; if (f.routed) r.routed_calls += 1
    f.buckets.forEach((v, i) => { r.tokens[i] += v })
    r.complete = r.complete && f.complete
    day.revision += 1

    const probe = { schema_version: REPORT_SCHEMA_VERSION, client_version: clientVersion, reporting_run_id: runId, sequence: Math.max(1, sequence), usage_day: f.day, final: false, rows: rowsOf(day) }
    if (!validateUsageReport(probe, { now: now(), clientVersion })) { stopped = true; invalidate(); return false }
    return true
  }
  return {
    observe(fact) {

      let f
      try { f = numericFact(fact, now()) } catch (_) { return Promise.resolve(false) }
      if (!f || !alive || stopped) return Promise.resolve(false)
      const gen = generation
      const work = observationChain.then(async () => {
        if (!alive || stopped || gen !== generation) return false
        const authorized = await gate()
        if (!authorized || !alive || stopped || gen !== generation || authorized.generation !== generation) return false
        prune()
        if (!commit(f)) return false
        freshObservation = true

        if (!blocked() && !busy && lastSend === null) void send()
        else schedule()
        return true
      })
      observationChain = work.catch(() => false)
      return work
    },

    setWeekly() { return alive && !stopped },
    invalidate,
    async refresh() { if (!alive) return false; const authorized = await gate(); return !!authorized },
    async end() {
      if (!alive || stopped || ended) return false
      ended = true
      await observationChain
      const authorized = await gate()
      if (!authorized || blocked() || days.size === 0) return false
      cancelTimer(); finalPending = true
      if (busy || retry) { schedule(); return false }
      return send()
    },
    dispose() { alive = false; invalidate(); days.clear(); context = null },
    current: () => ({ sequence, inFlight: busy, sessionBlocked, cappedUntil, stopped, reportingRunId: runId, rows: Array.from(days.entries()).map(([usageDay, day]) => ({ usageDay, rows: rowsOf(day) })) }),
  }
}
