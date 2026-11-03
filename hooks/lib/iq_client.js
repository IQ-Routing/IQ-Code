import { VERSION } from './pins.js'
import { LIMIT_AWARE_ENABLED } from './usage_flags.js'
import { TASK_FACTS_ENABLED } from './release_flags.js'
import { withoutInjectedBlocks, subagentBriefText, subagentBriefCut, trivialTurn } from './trivial_turn.js'




import { canonicalModel, tierOf, EFFORTS } from './models.js'
import { limitsBlock } from './limits.js'

export const DEFAULT_BASE = 'https://gateway.iq-routing.com/v1'
export const CLIENT_NAME = 'claude-code-mod'
export const SYSTEM_LINE = 'This is a Claude Code coding session.'



export const DEFAULT_DEADLINE_MS = 4000
export const COLD_DEADLINE_MS = 7000
export const ROUTE_IDLE_MS = 10 * 60 * 1000
export const MIN_DEADLINE_MS = 1000
export const MAX_DEADLINE_MS = 8000
export const ALLOWANCE_CODE = 'subscription_routing_allowance_exceeded'

export const ROUTING_PLAN_TEXT = 'Routing needs the Personal plan ($6/month). Nothing was sent to IQ for routing. iq-routing.com/billing See /iq.'

export const ROUTING_REFUSED_TEXT = 'Routing needs the Personal plan ($6/month). IQ did not route this prompt; kept your model. iq-routing.com/billing See /iq.'

export const ROUTING_KEY_TEXT = 'Routing is paused: IQ did not accept your key. Check it, then type /iq-route on.'

export const FREE_ROUTING = Object.freeze({ monthlyCode: 'free_quota_exhausted', dailyCode: 'free_global_daily_quota_exhausted', allowance: 100,
  monthlyText: ROUTING_REFUSED_TEXT, dailyText: ROUTING_REFUSED_TEXT })
export const BACKOFF_MS = 10 * 60 * 1000
export const HISTORY_TOKENS = 8000
export const CHARS_PER_TOKEN = 4
export const MAX_HISTORY_MESSAGES = 24



export function cleanText(t) {
  if (typeof t !== 'string') return ''


  if (!t.includes('>')) return t.trim()
  const raw = withoutInjectedBlocks(t).trim()
  const clean = raw.replace(/<\/?pasted_content(?=[\s/>])[^>]{0,256}>/gi, '').trim()
  const chars = (text) => text.replace(/\s/g, '').length
  const rawChars = chars(raw)

  return rawChars > 0 && (clean === '' || chars(clean) < rawChars * 0.1) ? raw : clean
}


export const CONTEXT_REMOVED = '[Claude Code context removed]'
function nonemptyPrompt(t) {
  return cleanText(t) || (typeof t === 'string' && /\S/.test(t) ? CONTEXT_REMOVED : '')
}

export function userOrigin(e) {
  return !!(e && e.origin && (e.origin.kind === 'composer' || e.origin.kind === 'bridge'))
}


export function historyFrom(rows, promptText, capChars, secrets) {
  if (!Array.isArray(rows)) return []
  const out = []
  let used = 0
  for (let i = rows.length - 1; i >= 0 && out.length < MAX_HISTORY_MESSAGES; i--) {
    const r = rows[i]
    if (!r || r.role !== 'user' || r.source !== 'typed') continue
    const t = scrub(cleanText(r.text), secrets)
    if (t === '') continue
    const room = capChars - used
    if (room < 200) break
    const piece = t.length <= room ? t : t.slice(t.length - room)
    out.push({ role: 'user', content: piece })
    used += piece.length
    if (t.length > room) break
  }
  return out.reverse()
}


function cutPrompt(text, maxChars) {
  if (text.length <= maxChars) return text
  const half = Math.floor(maxChars / 2)
  return text.slice(0, half) + '\n...\n' + text.slice(text.length - half)
}



export function buildEstimateBody(rows, promptText, secrets) {
  const capChars = HISTORY_TOKENS * CHARS_PER_TOKEN
  const prompt = cutPrompt(scrub(nonemptyPrompt(promptText), secrets), Math.floor(capChars / 2))
  const history = historyFrom(rows, promptText, Math.max(capChars - prompt.length, 0), secrets)
  const messages = [{ role: 'system', content: SYSTEM_LINE }, ...history, { role: 'user', content: prompt }].map((m) => ({ role: m.role, content: scrub(m.content, secrets) }))
  let chars = 0
  for (const m of messages) chars += m.content.length
  return { body: { model: 'auto', messages, stream: false }, sent: { messages: messages.length, chars } }
}


export function subagentType(value) {
  return typeof value === 'string' && /^[A-Za-z0-9_.:-]{1,64}$/.test(value) ? value : 'unknown'
}



function withoutCompleteToolBlocks(text) {
  const opens = [], ranges = []
  for (const tag of text.matchAll(/<(\/?)tool(?=[\s/>])[^>]{0,256}>/gi)) {
    if (!tag[1]) {
      if (!/\/\s*>$/.test(tag[0])) opens.push(tag.index)
      continue
    }
    const start = opens.pop()
    if (start === undefined) continue
    while (ranges.length && ranges[ranges.length - 1][0] >= start) ranges.pop()
    ranges.push([start, tag.index + tag[0].length])
  }
  let out = '', cursor = 0
  for (const [start, end] of ranges) { out += text.slice(cursor, start); cursor = end }
  return out + text.slice(cursor)
}


export function subagentBrief(prompt) {
  return withoutCompleteToolBlocks(nonemptyPrompt(subagentBriefText(typeof prompt === 'string' ? prompt : '')))
}



export function unratableBrief(prompt) {
  const brief = subagentBrief(prompt)
  return !/\S/.test(brief) || brief === CONTEXT_REMOVED || trivialTurn(brief) || subagentBriefCut(prompt)
}





export function buildRouteBody(rows, promptText, secrets, facts) {
  const built = buildEstimateBody(rows, promptText, secrets)
  const routing = { chosen: { ...facts.chosen }, last_served: facts.last_served ? { ...facts.last_served } : null,
    seconds_since_last_call: facts.seconds_since_last_call ?? null, context_tokens: facts.context_tokens ?? null,
    cached_prefix_tokens: facts.cached_prefix_tokens || 0, cache_ttl_seconds: [300, 3600].includes(facts.cache_ttl_seconds) ? facts.cache_ttl_seconds : null,
    turn_kind: facts.turn_kind || 'main' }
  if (LIMIT_AWARE_ENABLED && facts.limits) routing.limits = limitsBlock({ ...facts.limits,
    ...(typeof facts.allow_fable === 'boolean' ? { allow_fable: facts.allow_fable } : {}) })
  if (routing.turn_kind === 'subagent') {
    routing.subagent_type = subagentType(facts.subagent_type)
    routing.subagent_read_only = facts.subagent_read_only === true
    routing.subagent_rating_opt_in = true

    routing.subagent_brief = scrub(subagentBrief(facts.subagent_brief || ''), secrets).slice(0, 16000)
  }
  let version = 2
  if (routing.turn_kind !== 'subagent' && facts.contract_version !== 2) {
    const outcome = lastOutcomeWire(facts.last_outcome)
    if (outcome !== null) { routing.last_outcome = outcome; version = 3 }
    else if (facts.contract_version === 3) version = 3
  }
  return { body: { ...built.body, contract_version: version, routing }, sent: built.sent }
}



export const MAX_OUTCOME_ENTRIES = 64
export const OUTCOMES_BODY_BYTES = 64 * 1024
const OUTCOME_ID = /^[A-Za-z0-9_-]{8,64}$/


const OUTCOME_MODELS = new Set(['claude-fable-5', 'claude-fable-5-1', 'claude-haiku-4-5', 'claude-haiku-5-5', 'claude-mythos-5', 'claude-mythos-5-1',
  'claude-opus-4-8', 'claude-opus-5', 'claude-opus-5-5', 'claude-sonnet-5', 'claude-sonnet-5-5'])
const OUTCOME_BILLING = ['subscription', 'api', 'unknown']
const DECISION_REF = /^d1\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/
const idLike = (v) => typeof v === 'string' && OUTCOME_ID.test(v)
const count = (n) => Number.isSafeInteger(n) && n >= 0


export function isDecisionRef(value) {
  return typeof value === 'string' && value.length <= 400 && DECISION_REF.test(value)
}

function outcomeEntry(e) {
  if (!e || typeof e !== 'object' || Array.isArray(e) || !idLike(e.entry_id)) return null
  const s = e.served && typeof e.served === 'object' ? e.served : {}
  const t = e.tokens && typeof e.tokens === 'object' ? e.tokens : {}
  if (![e.calls, t.input, t.output, t.cache_read, t.cache_write_5m, t.cache_write_1h, e.wall_ms, e.age_s].every(count)) return null
  const model = canonicalModel(s.model)
  const known = OUTCOME_MODELS.has(model)
  return {
    entry_id: e.entry_id,
    decision_ref: isDecisionRef(e.decision_ref) ? e.decision_ref : null,
    turn_kind: e.turn_kind === 'subagent' ? 'subagent' : 'main',
    served: { model: known ? model : 'unknown', effort: EFFORTS.includes(s.effort) ? s.effort : null },
    billing: OUTCOME_BILLING.includes(e.billing) ? e.billing : 'unknown',
    calls: e.calls,
    tokens: { input: t.input, output: t.output, thinking: count(t.thinking) && t.thinking <= t.output ? t.thinking : null,
      cache_read: t.cache_read, cache_write_5m: t.cache_write_5m, cache_write_1h: t.cache_write_1h },
    wall_ms: e.wall_ms, age_s: e.age_s, cold_start: e.cold_start === true,
    usage_status: !known || e.usage_status === 'incomplete' ? 'incomplete' : 'complete',
  }
}



export function lastOutcomeWire(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value) || (value.v !== undefined && value.v !== 1) ||
      !idLike(value.session_ref) || !Array.isArray(value.entries)) return null
  const seen = new Set(), entries = []
  for (const raw of value.entries) {
    if (entries.length >= MAX_OUTCOME_ENTRIES) break
    const entry = outcomeEntry(raw)
    if (entry === null || seen.has(entry.entry_id)) continue
    seen.add(entry.entry_id)
    entries.push(entry)
  }
  return entries.length > 0 ? { v: 1, session_ref: value.session_ref, entries } : null
}


export function deadlineFrom(raw, fallback = DEFAULT_DEADLINE_MS) {
  const t = typeof raw === 'string' ? raw.trim() : ''
  if (!/^-?\d+(\.\d+)?$/.test(t)) return fallback
  return Math.min(MAX_DEADLINE_MS, Math.max(MIN_DEADLINE_MS, Math.round(Number(t))))
}


export function baseUrl(raw, dev = false) {
  const s = typeof raw === 'string' && raw.trim() !== '' ? raw.trim() : DEFAULT_BASE
  if (/\s|\\/.test(s)) return null
  try {
    const u = new URL(s)
    if (u.username || u.password || u.search || u.hash || u.pathname.replace(/\/+$/, '') !== '/v1') return null
    const prod = u.protocol === 'https:' && u.hostname === 'gateway.iq-routing.com' && u.port === ''
    if (!prod) return localBaseUrl(u, dev)
    return u.origin + '/v1'
  } catch (_) {
    return null
  }
}


let localBaseUrl = () => null
let localDestination = () => null

export function destinationFrom(user) {
  return localDestination(user) || { base: DEFAULT_BASE, dev: false, host: new URL(DEFAULT_BASE).host }
}


export function effortSettings(s) {
  const out = {}
  if (!s || typeof s !== 'object') return out
  if (typeof s.model === 'string') out.model = s.model
  if (typeof s.effortLevel === 'string') out.effortLevel = s.effortLevel
  if (s.modelSettings && typeof s.modelSettings === 'object') {
    out.modelSettings = Object.create(null)
    for (const [name, v] of Object.entries(s.modelSettings)) {
      if (v && typeof v.effortLevel === 'string') out.modelSettings[name] = { effortLevel: v.effortLevel }
    }
  }
  return out
}

export const MAX_RESPONSE_BYTES = 64 * 1024


export function usageRequest({ base, key, version, dev = false }) {
  const b = baseUrl(base, dev)
  if (b === null) return null
  return { url: b + '/claude-code/usage', init: { method: 'GET', headers: {
    accept: 'application/json', authorization: 'Bearer ' + key, 'x-iq-client': CLIENT_NAME + '/' + version,
  } } }
}

const PAID_PLAN_TIERS = ['personal', 'paying', 'team', 'enterprise']
export function isFreePlan(plan) {
  return !!plan && (plan.tier === 'free' || (plan.allowance === FREE_ROUTING.allowance && !PAID_PLAN_TIERS.includes(plan.tier)))
}
export function parseRoutingPlan(text) {
  if (typeof text !== 'string' || text.length > MAX_RESPONSE_BYTES || new TextEncoder().encode(text).length > MAX_RESPONSE_BYTES) return null
  try {
    const j = JSON.parse(text)
    if (!j || typeof j !== 'object' || Array.isArray(j)) return null
    const rawTier = j.plan_tier ?? j.plan?.tier ?? j.tier ?? j.usage?.plan_tier ?? j.usage?.tier
    const tier = typeof rawTier === 'string' ? rawTier.trim().toLowerCase() : null
    const allowance = j.usage?.allowance ?? j.allowance
    const plan = { tier: ['free', ...PAID_PLAN_TIERS].includes(tier) ? tier : null,
      allowance: Number.isSafeInteger(allowance) && allowance >= 0 ? allowance : null }
    return plan.tier !== null || plan.allowance !== null ? plan : null
  } catch (_) { return null }
}


export function settingsRequest({ base, key, dev = false }) {
  const b = baseUrl(base, dev)
  if (b === null || typeof key !== 'string' || key === '') return null
  return { url: b + '/claude-code/settings', init: { method: 'GET', headers: { accept: 'application/json', authorization: 'Bearer ' + key } } }
}



const SHARING_STATES = ['not_collected', 'member_choice', 'required']
function calendarDate(s) {
  if (typeof s !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return false
  const t = Date.parse(s + 'T00:00:00Z')
  return Number.isFinite(t) && new Date(t).toISOString().slice(0, 10) === s
}
export function parseDataPolicy(p) {
  if (!p || typeof p !== 'object' || Array.isArray(p) || !SHARING_STATES.includes(p.share_usage_facts) ||
      typeof p.outcomes !== 'boolean' || typeof p.daily_totals !== 'boolean' || !count(p.policy_version)) return null
  const collected = p.share_usage_facts !== 'not_collected'
  const notice = p.ranks_notice && typeof p.ranks_notice === 'object' && !Array.isArray(p.ranks_notice) ? p.ranks_notice : null
  return { share_usage_facts: p.share_usage_facts, outcomes: collected && p.outcomes, daily_totals: collected && p.daily_totals,
    policy_version: p.policy_version,
    workspace_name: typeof p.workspace_name === 'string' ? displayText(p.workspace_name).trim().slice(0, 80) : '',
    ranks_notice: notice !== null && calendarDate(notice.starts_on) ? { starts_on: notice.starts_on } : null }
}


export function parseSettingsResponse(res) {
  if (!res || res.status !== 200 || typeof res.text !== 'string' || res.text.length > 4096 || new TextEncoder().encode(res.text).length > 4096) return null
  try {
    const o = JSON.parse(res.text)
    if (!o || typeof o !== 'object' || Array.isArray(o) || !['keep', 'drop', 'ask'].includes(o.advisorMode) ||
        !['usd', 'plan_pct'].includes(o.budgetUnit) || typeof o.animation !== 'boolean') return null
    const n = o.defaultTaskBudget
    if (n !== null && (typeof n !== 'number' || !Number.isFinite(n) || n <= 0 || o.budgetUnit === 'plan_pct' && n > 100)) return null
    const policy = Object.hasOwn(o, 'data_policy') ? parseDataPolicy(o.data_policy) : null
    return { advisorMode: o.advisorMode, budgetUnit: o.budgetUnit, animation: o.animation, defaultTaskBudget: n, ...(policy ? { data_policy: policy } : {}) }
  } catch (_) { return null }
}


export const AUTH_VERIFICATION_URL = 'https://iq-routing.com/iq-code/activate'
export const AUTH_RESPONSE_BYTES = 8192
const AUTH_ACTIONS = new Set(['start', 'token', 'complete', 'logout'])
export function authRequest({ base, dev = false, action, secret, platform, version }) {
  const b = baseUrl(base, dev)
  if (!b || !AUTH_ACTIONS.has(action)) return null
  const headers = { 'content-type': 'application/json', accept: 'application/json' }
  if (action !== 'start') {
    if (typeof secret !== 'string' || secret.length < 1 || secret.length > 4096 || !/^[A-Za-z0-9._~+\/-]+=*$/.test(secret)) return null
    headers.authorization = 'Bearer ' + secret
  }
  const os = ({ darwin: 'macos', linux: 'linux', win32: 'windows', macos: 'macos', windows: 'windows' })[platform] || 'unknown'
  const label = typeof version === 'string' && /^[0-9]{1,3}(?:\.[0-9]{1,3}){1,3}(?:-[a-z0-9.]{1,12})?$/.test(version) && version.length <= 32 ? version : VERSION
  const body = action === 'start' ? { client_id: 'iq-code', version: 1, os, client_version: label } :
    action === 'token' ? { client_id: 'iq-code', grant_type: 'urn:ietf:params:oauth:grant-type:device_code' } : {}
  const path = action === 'logout' ? '/iq-code/logout' : '/iq-code/device/' + action



  return { url: b + path, init: { method: 'POST', redirect: 'error', headers, body: JSON.stringify(body) } }
}

function authExpiry(value) {
  if (value === undefined || value === null) return null
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?(?:Z|[+-]\d{2}:\d{2})$/.test(value)) return undefined
  const [year, month, day, hour, minute, second] = value.slice(0, 19).split(/[-T:]/).map(Number)
  if (month < 1 || month > 12 || day < 1 || day > new Date(Date.UTC(year, month, 0)).getUTCDate() ||
    hour > 23 || minute > 59 || second > 59 || /[+-]/.test(value.slice(19)) &&
    (Number(value.slice(-5, -3)) > 23 || Number(value.slice(-2)) > 59)) return undefined
  const ms = Date.parse(value)
  return Number.isFinite(ms) ? new Date(ms).toISOString() : undefined
}


export function parseAuthResponse(res, req, action) {
  if (!res || !Number.isInteger(res.status) || !req || !AUTH_ACTIONS.has(action)) return { ok: false, code: 'malformed' }
  if (res.status >= 300 && res.status < 400 || res.redirected === true) return { ok: false, code: 'redirect_rejected' }
  if (res.url !== undefined && res.url !== '') {
    try { if (new URL(res.url).origin !== new URL(req.url).origin) return { ok: false, code: 'redirect_rejected' } }
    catch (_) { return { ok: false, code: 'redirect_rejected' } }
  }
  const text = res.text === undefined && [204, 205].includes(res.status) ? '' : res.text
  if (typeof text !== 'string' || text.length > AUTH_RESPONSE_BYTES || new TextEncoder().encode(text).length > AUTH_RESPONSE_BYTES) return { ok: false, code: 'malformed' }
  let j = {}
  try { if (text !== '') j = JSON.parse(text) } catch (_) { return { ok: false, code: 'malformed' } }
  if (!j || typeof j !== 'object' || Array.isArray(j)) return { ok: false, code: 'malformed' }
  const rawError = typeof j.error === 'string' ? j.error : j.error && j.error.code || j.code
  const known = new Set(['authorization_pending', 'slow_down', 'access_denied', 'expired_token', 'invalid_grant'])
  if (res.status < 200 || res.status >= 300 || rawError) {
    const code = known.has(rawError) ? rawError : res.status === 429 ? 'rate_limited' : res.status >= 500 ? 'unavailable' :
      res.status === 404 ? 'feature_unavailable' : [401, 403].includes(res.status) ? 'credential_rejected' : 'auth_failed'
    return { ok: false, code }
  }
  if (action === 'start') {
    if (typeof j.device_code !== 'string' || !/^[A-Za-z0-9_-]{32,128}$/.test(j.device_code) ||
      typeof j.user_code !== 'string' || !/^[A-HJ-NP-Z2-9]{5}-[A-HJ-NP-Z2-9]{5}$/.test(j.user_code) ||
      !Number.isInteger(j.expires_in) || j.expires_in < 1 || j.expires_in > 600 ||
      !Number.isInteger(j.interval) || j.interval < 1 || j.interval > 60 ||
      j.verification_uri !== undefined && j.verification_uri !== AUTH_VERIFICATION_URL) return { ok: false, code: 'malformed' }
    return { ok: true, deviceCode: j.device_code, userCode: j.user_code, expiresIn: j.expires_in, interval: Math.max(5, j.interval) }
  }
  if (action === 'token') {
    const key = typeof j.iq_api_key === 'string' ? j.iq_api_key : j.access_token
    const expiry = authExpiry(j.expires_at)
    if (typeof key !== 'string' || key.length < 1 || key.length > 4096 || !/^[A-Za-z0-9._~+\/-]+=*$/.test(key) || expiry === undefined || typeof j.routing_eligible !== 'boolean') return { ok: false, code: 'malformed' }
    return { ok: true, key, keyExpiresAt: expiry, routingEligible: j.routing_eligible }
  }
  return { ok: true }

}


export function taskHeader(f) {
  try {
    if (!f || typeof f !== 'object' || Array.isArray(f)) return null
    const caps = { L: 100, s: 16, i: 31536000, t: 64, st: 999, e: 999, a: 999, o: 999,
      f2: 999, f3: 999, k1: 100000, k2: 100000, k3: 100000, at: 1, u: 9, og: null, pt: 100000 }
    const fields = Object.keys(caps)
    if (Object.keys(f).length !== fields.length || fields.some(key => !Object.hasOwn(f, key))) return null
    const parts = ['v1']
    for (const key of fields) {
      const value = f[key]
      if (key === 'og') { if (!['l', 'r', 's', 'c', 'n'].includes(value)) return null }
      else if (value === null && ['L', 'k1', 'k2', 'k3'].includes(key)) { parts.push(key + '=-'); continue }
      else if (!Number.isSafeInteger(value) || value < (key === 'L' ? 10 : 0) || value > caps[key]) return null
      parts.push(key + '=' + value)
    }
    return parts.join(';')
  } catch (_) { return null }
}




export function estimateRequest({ base, key, body, named, version, dev = false, taskFacts }) {
  const b = baseUrl(base, dev)
  if (b === null) return null
  const path = '/claude-code/route'
  const headers = {
    'content-type': 'application/json',
    accept: 'application/json',
    authorization: 'Bearer ' + key,
    'x-iq-client': CLIENT_NAME + '/' + version,
    ...(body?.routing?.turn_kind === 'subagent' ? {} : { 'x-iq-cc-keep': '1' }),
    'x-iq-cc-model-explicit': named?.modelExplicit === false ? 'false' : 'true',
    'x-iq-cc-effort-explicit': named?.effortExplicit === true ? 'true' : 'false',
  }
  if (named && typeof named.model === 'string' && named.model !== '') headers['x-iq-cc-named-model'] = canonicalModel(named.model)
  if (named && EFFORTS.includes(named.effort)) {
    headers['x-iq-cc-named-effort'] = named.effort
  }
  if (TASK_FACTS_ENABLED && body?.routing?.turn_kind === 'main') {
    const task = taskHeader(taskFacts)
    if (task !== null) headers['x-iq-cc-task'] = task
  }
  return { url: b + path, init: { method: 'POST', headers, body: JSON.stringify(body) } }
}




export function outcomesRequest({ base, key, version, dev = false, lastOutcome, last_outcome, body }) {
  const b = baseUrl(base, dev)
  const outcome = lastOutcomeWire(lastOutcome ?? last_outcome ?? body?.last_outcome)
  if (b === null || typeof key !== 'string' || key === '' || outcome === null) return null
  const text = JSON.stringify({ contract_version: 3, last_outcome: outcome })
  if (new TextEncoder().encode(text).length > OUTCOMES_BODY_BYTES) return null
  return { url: b + '/claude-code/outcomes', init: { method: 'POST', headers: {
    'content-type': 'application/json',
    accept: 'application/json',
    authorization: 'Bearer ' + key,
    'x-iq-client': CLIENT_NAME + '/' + (typeof version === 'string' && version !== '' ? version : VERSION),
  }, body: text } }
}




export function downgradeRouteRequest(request) {
  try {
    const body = JSON.parse(request.init.body)
    if (!body || typeof body !== 'object' || body.contract_version !== 3 || !body.routing || typeof body.routing !== 'object') return false
    body.contract_version = 2
    delete body.routing.last_outcome
    request.init.body = JSON.stringify(body)
    return true
  } catch (_) { return false }
}


function withoutOutcomeFacts(request) {
  const text = request.init.body
  if (typeof text !== 'string' || !/"contract_version"\s*:\s*3/.test(text)) return
  if (downgradeRouteRequest(request)) return

  try {
    const body = JSON.parse(text)
    if (body && typeof body === 'object' && body.contract_version === 3 && body.last_outcome && typeof body.last_outcome === 'object') {
      request.init.body = JSON.stringify({ ...body, last_outcome: { ...body.last_outcome, entries: [] } })
    }
  } catch (_) {}
}




export function applyDataFeaturesPreference(request, usageReporting) {
  request.init.headers['x-iq-data-features'] = usageReporting === 'on' ? 'on' : 'off'
  if (usageReporting !== 'on') withoutOutcomeFacts(request)
}




export function consumeRouteReset(router, request) {
  if (!router || !router.resetNextRoute) return
  router.resetNextRoute = false
  try {
    const body = JSON.parse(request.init.body)
    if (body && body.routing && typeof body.routing === 'object') {
      body.routing.last_served = null
      body.routing.seconds_since_last_call = null
      request.init.body = JSON.stringify(body)
    }
  } catch {}
}

const REQUEST_ID = /^[A-Za-z0-9_.:-]{1,80}$/
export const MAX_ROUTE_HOLD = 32
export const MAX_ROUTE_HOLD_SECONDS = 60

export function parseTaskBlock(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value) ||
      Object.keys(value).length !== 5 || ['v', 'level10', 'streak', 'basis', 'enforced'].some(key => !Object.hasOwn(value, key)) ||
      value.v !== 1 || !Number.isSafeInteger(value.level10) || value.level10 < 10 || value.level10 > 100 ||
      !Number.isSafeInteger(value.streak) || value.streak < 0 || value.streak > 16 ||
      !['prompt', 'task', 'judge_failed', 'compat_judge_failed'].includes(value.basis) || typeof value.enforced !== 'boolean') return null
  return { v: 1, level10: value.level10, streak: value.streak, basis: value.basis, enforced: value.enforced }
}

function responseJson(text) {

  if (typeof text !== 'string' || text.length > MAX_RESPONSE_BYTES || new TextEncoder().encode(text).length > MAX_RESPONSE_BYTES) return null
  try { return JSON.parse(text) } catch (_) { return null }
}




export function parseRoute(text) {
  return routeFromJson(responseJson(text))
}


const ACK_STATUSES = ['queued', 'rejected', 'not_collected']
function ackFrom(value) {
  return value && typeof value === 'object' && !Array.isArray(value) && ACK_STATUSES.includes(value.status) && count(value.entries)
    ? { status: value.status, entries: value.entries } : null
}

export function routeFromJson(j) {
  if (!j || typeof j !== 'object' || Array.isArray(j) || j.object !== 'iq.claude_code_route') return { ok: false, code: 'malformed' }
  let block = j.claude_code && typeof j.claude_code === 'object' && !Array.isArray(j.claude_code) ? j.claude_code : null
  const hold = block && block.v === 2 ? block.hold : null
  const expiry = block && block.v === 2 ? block.hold_expires_in_seconds : null
  const hasTask = TASK_FACTS_ENABLED && Object.hasOwn(block || {}, 'task')
  const task = hasTask && block.v === 2 ? parseTaskBlock(block.task) : null

  if (hasTask && task === null) { block = { ...block }; delete block.task }
  return {
    ok: true,
    request_id: typeof j.request_id === 'string' && REQUEST_ID.test(j.request_id) ? j.request_id : null,
    tier: tierOf(block && block.tier) || tierOf(block && typeof block.reason_code === 'string' && block.reason_code.replace(/^iq_/, '')),
    block,
    ...(task ? { task } : {}),
    ...(Object.hasOwn(block || {}, 'hold') ? { hold: Number.isSafeInteger(hold) && hold >= 0 && hold <= MAX_ROUTE_HOLD ? hold : null } : {}),
    ...(Object.hasOwn(block || {}, 'hold_expires_in_seconds') ? { hold_expires_in_seconds: Number.isSafeInteger(expiry) && expiry >= 1 && expiry <= MAX_ROUTE_HOLD_SECONDS ? expiry : null } : {}),

    ...(Object.hasOwn(j, 'decision_ref') ? { decision_ref: isDecisionRef(j.decision_ref) ? j.decision_ref : null } : {}),
    ...(Object.hasOwn(j, 'last_outcome_ack') ? { last_outcome_ack: ackFrom(j.last_outcome_ack) } : {}),
  }
}


function errorCodeFromJson(j) {
  const c = j && j.error && typeof j.error === 'object' ? j.error.code : j && j.code
  return typeof c === 'string' ? c : ''
}



function errorMessageFromJson(j) {
  if (!j || typeof j !== 'object') return ''
  const found = [j.error && typeof j.error === 'object' ? j.error.message : undefined, j.detail,
    j.detail && typeof j.detail === 'object' ? j.detail.message : undefined, j.message].find((v) => typeof v === 'string')
  return found === undefined ? '' : found
}


export const CONTRACT_REFUSAL_TEXT = 'Unsupported routing contract version.'
export const SHARING_REQUIRED_CODE = 'data_sharing_required'


export function routingUsage(text) {
  return usageFromJson(responseJson(text))
}

function usageFromJson(j) {
  try {
    const u = j.usage
    if (!u || !/^\d{4}-(?:0[1-9]|1[0-2])$/.test(u.month) || !Number.isSafeInteger(u.decisions) || u.decisions < 0 ||
        !Number.isSafeInteger(u.allowance) || u.allowance < 1 || u.decisions > u.allowance) return null
    return { month: u.month, decisions: u.decisions, allowance: u.allowance }
  } catch (_) { return null }
}






export function classifyResponse(res) {
  if (!res || typeof res.status !== 'number') return { kind: 'malformed', code: 'malformed' }
  if (typeof res.text !== 'string' || res.text.length > MAX_RESPONSE_BYTES || new TextEncoder().encode(res.text).length > MAX_RESPONSE_BYTES) return { kind: 'malformed', code: 'response_too_large' }

  const body = responseJson(res.text)
  const code = errorCodeFromJson(body)
  const usage = usageFromJson(body)
  if (res.status >= 400 && code === FREE_ROUTING.monthlyCode) return { kind: 'free_quota', code, usage }
  if (res.status >= 400 && code === FREE_ROUTING.dailyCode) return { kind: 'free_daily', code, usage }
  if (res.status === 403 && code === SHARING_REQUIRED_CODE) return { kind: 'sharing_required', code }
  if (res.status === 400 && errorMessageFromJson(body) === CONTRACT_REFUSAL_TEXT) return { kind: 'contract_unsupported', code: 'contract_unsupported' }
  if ([401, 403].includes(res.status)) return { kind: 'auth_required', code: 'key_rejected' }
  if (res.status === 402) return { kind: 'plan_required', code: 'plan_required' }
  if (LIMIT_AWARE_ENABLED && res.status === 409 && code === 'no_usage_left') return { kind: 'no_usage', code: 'no_usage_left' }
  if (res.status === 429) {
    if (code === ALLOWANCE_CODE) return { kind: 'allowance', code: 'allowance_exceeded' }
    return { kind: 'rate_limited', code: 'http_429' }
  }
  if (res.status >= 200 && res.status < 300) {
    const p = routeFromJson(body)
    return p.ok ? { kind: 'ok', parsed: p, code: null, usage } : { kind: 'malformed', code: 'malformed' }
  }
  return { kind: 'http', code: res.status >= 500 ? 'http_5xx' : 'http_' + res.status }
}



export function classifyOutcomesResponse(res) {
  if (!res || typeof res.status !== 'number') return { kind: 'malformed', code: 'malformed' }
  if (res.status >= 200 && res.status < 300) {
    const body = typeof res.text === 'string' ? responseJson(res.text) : null
    return { kind: 'ok', code: null, ack: body && typeof body === 'object' ? ackFrom(body.last_outcome_ack) : null }
  }
  return classifyResponse(res)
}



function scrubSecretLines(text) {
  const labels = /(?<![\w.-])([\w.-]+)(["']?\s*[:=])/g
  const lineBreak = c => c === '\n' || c === '\r' || c === '\u2028' || c === '\u2029'
  let scanned = 0, lineStart = 0, start = null, end = 0, cursor = 0, out = ''
  for (const match of text.matchAll(labels)) {
    const secret = /\b(?:password|passwd|secret)/i.test(match[1])
    const cookie = /\b(?:set-cookie|cookie)$/i.test(match[1]) && match[2].trim() === ':'
    if (!secret && !cookie) continue
    while (scanned < match.index) { if (lineBreak(text[scanned])) lineStart = scanned + 1; scanned++ }


    if (start !== null && lineStart > start && lineStart < end) continue
    const markerEnd = match.index + match[0].length
    if (start !== null && lineStart > end) {
      out += text.slice(cursor, start) + '[secret line]'; cursor = end; start = null
    }
    if (start === null) start = lineStart
    if (markerEnd > end) {
      end = markerEnd
      while (end < text.length && !lineBreak(text[end])) end++
    }
  }
  return start === null ? text : out + text.slice(cursor, start) + '[secret line]' + text.slice(end)
}

function scrubUrlCredentials(text) {
  const schemes = /(?<![a-z0-9+.-])([a-z0-9+.-]+):\/\//gi
  const credentials = /[^\s/@]*/y
  let match, cursor = 0, out = ''
  while ((match = schemes.exec(text)) !== null) {
    if (!/[a-z]/i.test(match[1])) continue
    credentials.lastIndex = schemes.lastIndex
    const segment = credentials.exec(text)[0]


    if (text[credentials.lastIndex] !== '@' || segment.lastIndexOf(':') < 1) continue
    out += text.slice(cursor, schemes.lastIndex) + '[key]@'
    cursor = credentials.lastIndex + 1; schemes.lastIndex = cursor
  }
  return out + text.slice(cursor)
}

function scrubAssignments(text) {
  const labels = /(?<![\w.-])([\w.-]+)(["']?\s*[:=]\s*["']?)/g
  const values = /[^\s"',;]+/y
  let match, cursor = 0, out = ''
  while ((match = labels.exec(text)) !== null) {
    if (!/(?:authorization|x-api-key|api[-_]?key|token|pwd|pass|auth)/i.test(match[1])) continue
    values.lastIndex = labels.lastIndex
    const value = values.exec(text)
    if (!value) continue



    if (/(?:^|[._-])(?:proxy[-_])?authorization$/i.test(match[1]) &&
        /^(?:Basic|Digest|Negotiate|NTLM|Token|ApiKey|OAuth)$/i.test(value[0])) {
      while (values.lastIndex < text.length && !/[\r\n\u2028\u2029]/.test(text[values.lastIndex])) values.lastIndex++
    }
    out += text.slice(cursor, value.index) + '[key]'
    cursor = values.lastIndex; labels.lastIndex = cursor
  }
  return out + text.slice(cursor)
}


export function scrub(text, secrets) {
  let s = typeof text === 'string' ? text : String(text)
  for (const k of secrets || []) {
    if (typeof k === 'string' && k.length > 0) s = s.split(k).join('[key]')
  }
  s = s.replace(/-----BEGIN [^\r\n]*(?:\r?\n|$)[\s\S]*?(?:-----END [^\r\n]*(?:\r?\n|$)|$)/g, '[key]')
  s = scrubSecretLines(s)
  s = s
    .replace(/\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/g, '[key]')
    .replace(/\bAIza[A-Za-z0-9_-]{35}\b/g, '[key]')
  s = scrubUrlCredentials(s)
  s = s
    .replace(/[0-9a-f]{32,}/gi, '[key]')
    .replace(/bearer\s+[A-Za-z0-9._~+/=-]+/gi, 'Bearer [key]')
  s = scrubAssignments(s)
  return s
    .replace(/\b\d{3}-\d{2}-\d{4}\b/g, '[private]')
    .replace(/\beyJ[A-Za-z0-9_-]{8,}(?:\.[A-Za-z0-9_-]+){0,2}\b/g, '[key]')
    .replace(/\b(?:sk|iq|ik|rk|pk|key|tok|token)[-_][A-Za-z0-9_-]{12,}\b/gi, '[key]')
    .replace(/\b[A-Za-z0-9_-]{40,}\b/g, '[key]')
}


export function safeErr(err, secrets) {
  let m = ''
  try {
    m = err && typeof err === 'object' && 'message' in err ? String(err.message) : String(err)
  } catch (_) {
    m = 'unprintable error'
  }
  return displayText(scrub(m, secrets).replace(/\s+/g, ' ')).slice(0, 200)
}


export function displayText(text) {
  return typeof text === 'string' ? text.replace(/[\u0000-\u001f\u007f-\u009f]/g, '') : ''
}
