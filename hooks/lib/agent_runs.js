
import { baseUrl } from './iq_client.js'
import { VERSION } from './pins.js'
import { randomUuid } from './outcome_buffer.js'

export const AGENT_RUN_TIMEOUT_MS = 10000
export const AGENT_RUN_FINISH_TIMEOUT_MS = 500
export const RECENT_REFS = 2000
export function boundedRunRefs(state) {
  return [...new Set([...state.refs].slice(-RECENT_REFS).concat(state.pending.flatMap(b => b.events.map(e => e.usage_ref))))]
}
export function markAgentRunsPrivate(tracker, calls) {
  if (!tracker?.measured) return
  tracker.agentRunsConsentOff = true
  if (!(tracker.measured.paid_usd > 0) && !calls.length && !tracker.inflight?.size && !tracker.agentRun?.runId) return
  tracker.agentRunsPrivateThrough = tracker.measured.paid_usd
  tracker.agentRunsPrivateHelpers = 0
  for (const pending of tracker.inflight?.values() || []) pending.agentRunsPrivate = true
  for (const call of calls) {
    call.agentRunsPrivate = true
    if (call.agentId || call.source && call.source !== 'main') tracker.agentRunsPrivateHelpers += call.measured?.paid_usd || 0
  }
  if (tracker.agentRunsClient) void tracker.agentRunsClient.ignore({ total: (tracker.agentRun.localBase || 0) + tracker.agentRunsPrivateThrough,
    helperTotal: (tracker.agentRun.helperBase || 0) + tracker.agentRunsPrivateHelpers }).catch(() => {})
}
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
const count = (n, max = 100000000) => Number.isSafeInteger(n) && n >= 0 && n <= max
const money = n => typeof n === 'number' && Number.isFinite(n) && n >= 0 && n <= 999999.999999

export function parsePrediction(prediction) {
  const value = prediction?.remaining_likely_usd
  if (typeof value !== 'string' || !/^(0|[1-9][0-9]{0,5})(\.[0-9]{1,6})?$/.test(value)) return null
  return money(Number(value)) ? Number(value) : null
}

export function startBody(ask, nonce, resumeOf) {
  if (!UUID.test(nonce)) return null
  const x = ask || {}
  const body = { client_nonce: nonce, client: { name: 'iq-code', version: VERSION }, ask: {
    prompt_chars: count(x.prompt_chars, 10000000) ? x.prompt_chars : 0,
    prompt_tokens_est: count(x.prompt_tokens_est, 10000000) ? x.prompt_tokens_est : 0,
    context_tokens_est: count(x.context_tokens_est) ? x.context_tokens_est : 0,
    attachment_count: count(x.attachment_count, 1000) ? x.attachment_count : 0,
    project_size_bucket: ['tiny', 'small', 'medium', 'large'].includes(x.project_size_bucket) ? x.project_size_bucket : 'unknown',
    effort: ['low', 'medium', 'high', 'max'].includes(x.effort) ? x.effort : 'unspecified',
    agent_profile: ['build', 'plan', 'explore'].includes(x.agent_profile) ? x.agent_profile : 'other',
  } }
  if (UUID.test(resumeOf)) body.resume_of = resumeOf
  return body
}

export function usageEvent(measured, seq, id) {
  const u = measured?.usage || {}
  if (typeof id !== 'string' || !/^[A-Za-z0-9._:-]{1,64}$/.test(id) || !money(measured?.paid_usd) ||
      typeof measured.model !== 'string' || !/^[A-Za-z0-9._:/-]{1,96}$/.test(measured.model)) return null
  const event = { seq, kind: 'usage_reported', usage_ref: id, model: measured.model,
    cost_usd: measured.paid_usd.toFixed(6), finish_class: measured.carriedOver ? 'unknown' : 'complete' }
  for (const [wire, key] of [['input_tokens', 'input'], ['output_tokens', 'output'], ['thinking_tokens', 'thinking'], ['cache_read_tokens', 'cache_read']]) {
    if (count(u[key])) event[wire] = u[key]
  }
  if (count(u.cache_write_5m) && count(u.cache_write_1h) && count(u.cache_write_5m + u.cache_write_1h)) event.cache_write_tokens = u.cache_write_5m + u.cache_write_1h
  return event
}

export function splitUsageEvents(events, uuid = randomUuid) {
  const batches = []
  let body = null
  for (const event of events) {
    if (!body) body = { turn_id: uuid(), want_action: true, events: [] }
    body.events.push(event)
    if (body.events.length > 200 || new TextEncoder().encode(JSON.stringify(body)).length > 65536) {
      body.events.pop(); batches.push(body)
      body = { turn_id: uuid(), want_action: true, events: [event] }
    }
  }
  if (body?.events.length) batches.push(body)
  return batches
}

export function newAgentRunsClient({ state, fetch, later, allowed, onChange = () => {}, costAsk = null, persist = async () => true, uuid = randomUuid }) {
  let chain = state.chain || Promise.resolve(null)
  const answers = new Map()
  const terminal = Symbol('terminal')
  state.refs ||= new Set()
  state.ignoredRefs ||= new Set()
  state.unreported_helper_calls ||= 0
  state.unreportedHelperUsd ||= 0
  state.spendFloor ||= 0; state.helperFloor ||= 0; state.unreportedHistoricalUsd ||= 0; state.historicalFloor ||= 0; state.epoch ||= 0
  let finishing = null
  state.reportedTotal ||= 0; state.queuedTotal ||= 0
  let latest = null
  let failures = 0
  const failed = () => { if (++failures >= 3) costAsk?.failOpen() }
  const freshRun = () => {
    state.resumeOf = state.finished ? null : state.runId
    if (state.finished) { state.spendFloor = state.sessionTotal || 0; state.helperFloor = state.unreportedHelperUsd; state.historicalFloor = state.unreportedHistoricalUsd }
    state.runId = null; state.startBody = null; state.seq = 0; state.pending.length = 0
    state.resumeNeeded = false; state.refs.clear(); state.reportedTotal = 0; state.queuedTotal = 0
    state.finished = false; state.finishAttempted = false; finishing = null
    answers.clear(); costAsk?.resetRun()
  }
  const live = () => !state.disabled && allowed() === true
  const clear = () => { state.remainingLikelyUsd = null; onChange() }
  async function request(path, body, access, statusOnly = false, resume = false, timeoutMs = AGENT_RUN_TIMEOUT_MS) {
    let timer
    const epoch = state.epoch
    const current = () => epoch === state.epoch && live()
    try {
      if (!current() || !body || typeof access.key !== 'string' || !access.key.trim()) return null
      const base = baseUrl(access.base, access.dev)
      if (!base) return null
      const timeout = new Promise(resolve => { timer = later(timeoutMs, () => resolve(null)) })
      const response = Promise.resolve().then(() => current() ? fetch(base + path, {
        method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json',
          authorization: 'Bearer ' + access.key.trim() }, body: JSON.stringify(body),
      }) : null).then(res => {

        if (epoch === state.epoch && res?.status === 404 && !statusOnly && !resume) { state.disabled = true; costAsk?.close(); clear() }
        return res
      }).catch(() => null)
      const res = await Promise.race([response, timeout])
      if (epoch !== state.epoch) return null
      if (res?.skipped) return null
      if (!res || res.status >= 500) { failed(); return null }
      if (res.status >= 400 && res.status < 500 && ![408, 429].includes(res.status)) {
        failures = 0
        let data = null
        try { if (typeof res.text === 'string' && res.text.length <= 65536) data = JSON.parse(res.text) } catch (_) {}
        return { [terminal]: true, runNotActive: resume && res.status === 404 || [data?.error?.code, data?.detail?.code, data?.code].includes('run_not_active') }
      }
      if (!current() || res.status < 200 || res.status >= 300) { failed(); return null }
      if (statusOnly) { failures = 0; return {} }
      if (typeof res.text !== 'string' || res.text.length > 65536) { failed(); return null }
      const data = JSON.parse(res.text)
      failures = 0
      return data
    } catch (_) { failed(); return null }
    finally { try { timer?.cancel() } catch (_) {} }
  }
  async function flushAnswers(access) {
    for (const [id, code] of answers) {
      if (!live()) break
      const result = await request('/agent-runs/' + state.runId + '/approvals/' + id + '/answer', { answer_code: code }, access, true)
      if (result !== null) answers.delete(id)
      if (result?.runNotActive) { freshRun(); break }
    }
  }
  const ignore = ({ calls = [], total = state.sessionTotal || 0, helperTotal = Math.max(state.unreportedHelperUsd, (state.helperBase || 0) + calls.filter(row => row.agentId).reduce((n, row) => n + (row.paid_usd || 0), 0)) }) => {
    let changed = false
    for (const ref of [...state.refs, ...calls.map(row => row.usage_ref)]) if (typeof ref === 'string' && !state.ignoredRefs.has(ref)) { state.ignoredRefs.add(ref); changed = true }
    state.ignoredRefs = new Set([...state.ignoredRefs].slice(-RECENT_REFS))
    if (total > state.spendFloor || state.runId || state.pending.length) {
      state.finished = true; freshRun()
      state.resumeOf = null; state.spendFloor = total; state.helperFloor = helperTotal
      state.epoch++; changed = true
    }
    if (!changed) return chain
    const save = async () => { await persist(state); return null }
    chain = chain.then(save, save); state.chain = chain
    return chain
  }
  return {
    ignore,
    finish(access) {
      if (finishing) return finishing

      finishing = (async () => {
        if (!state.runId || !live() || state.finishAttempted) return null
        state.finishAttempted = true
        state.finished = true

        if (!await persist(state)) return null
        const result = await request('/agent-runs/' + state.runId + '/finish', {
          finish_id: uuid(), terminal_state: 'presented', evidence: { schema_version: 1 },
        }, access, true, false, AGENT_RUN_FINISH_TIMEOUT_MS)
        return result
      })().catch(() => null)
      return finishing
    },
    answer(id, code, access) {
      if (!UUID.test(id) || !['approve', 'deny'].includes(code) || !state.runId || !live()) return Promise.resolve(null)
      answers.set(id, code)
      return flushAnswers(access)
    },

    stop({ enabled, measured, calls, total, privateThrough = 0, privateHelperUsd = 0, ask, onQueued = () => {}, ...access }) {
      const legacyRef = calls === undefined ? uuid() : null
      if (calls === undefined && !usageEvent(measured, 1, legacyRef)) return Promise.resolve(null)
      const snapshot = { legacy: calls === undefined, calls: calls ?? [{ ...measured, usage_ref: legacyRef }],
        total: total ?? state.spendFloor + state.queuedTotal + Math.max(0, state.unreportedHelperUsd - state.helperFloor) + (measured?.paid_usd || 0) }
      if (enabled !== true || !live()) return ignore({ ...snapshot })
      if (privateThrough > state.spendFloor) void ignore({ calls: snapshot.calls.filter(c => c.private), total: privateThrough, helperTotal: privateHelperUsd })
      const epoch = state.epoch
      const current = () => live() && epoch === state.epoch
      const send = async () => {
        try {
          if (!current()) return null
          if (state.finished) freshRun()
          latest = snapshot
          state.sessionTotal = Math.max(state.sessionTotal || 0, snapshot.total)
          const queue = () => {
            const events = []
            const helpers = latest.calls.filter(row => row.agentId)
            const helperUsd = helpers.reduce((n, row) => n + (money(row.paid_usd) ? row.paid_usd : 0), 0)
            state.unreportedHelperUsd = latest.legacy ? state.unreportedHelperUsd + helperUsd : Math.max(state.unreportedHelperUsd, (state.helperBase || 0) + helperUsd)
            state.unreported_helper_calls = Math.max(state.unreported_helper_calls, (state.helperCallsBase || 0) + helpers.length)
            for (const row of latest.calls) if (row.agentId || row.private) state.ignoredRefs.add(row.usage_ref)
            state.ignoredRefs = new Set([...state.ignoredRefs].slice(-RECENT_REFS))
            const eligible = Math.max(0, latest.total - state.spendFloor - Math.max(0, state.unreportedHelperUsd - state.helperFloor) - Math.max(0, state.unreportedHistoricalUsd - state.historicalFloor))
            const available = Math.max(0, eligible - state.queuedTotal)
            if (available <= 0) return 0
            let added = 0


            for (const row of latest.calls.slice().reverse()) {
              if (row.agentId || row.private || state.refs.has(row.usage_ref) || state.ignoredRefs.has(row.usage_ref)) continue
              const event = usageEvent(row, 0, row.usage_ref)
              if (!event || Number(event.cost_usd) > available - added + 0.000001) continue
              events.push(event); added += Number(event.cost_usd)
            }
            events.reverse()
            const missing = Math.max(0, available - added)
            if (missing >= 0.000001) events.unshift(usageEvent({ model: 'carried-over', paid_usd: missing, carriedOver: true }, 0, 'carried-over.' + uuid()))
            const first = state.seq + state.pending.reduce((n, body) => n + body.events.length, 0)
            events.forEach((event, i) => { event.seq = first + i + 1 })
            const bodies = splitUsageEvents(events, uuid).slice(0, Math.max(0, 8 - state.pending.length))
            state.pending.push(...bodies)
            const queued = bodies.flatMap(body => body.events)
            for (const event of queued) state.refs.add(event.usage_ref)
            state.refs = new Set(boundedRunRefs(state))
            if (queued.length) {
              state.queuedTotal += queued.reduce((n, e) => n + Number(e.cost_usd || 0), 0)
              onQueued()
            }
            return queued.length
          }
          queue()
          if (!state.pending.length && !(state.resumeNeeded && state.runId)) return null
          if (state.resumeNeeded && state.runId) {
            const resumed = await request('/agent-runs/' + state.runId + '/resume',
              { planned_keys: ['0'.repeat(64)] }, access, false, true)
            if (!current()) return null
            if (!resumed) { clear(); return null }
            if (resumed[terminal]) {
              if (!resumed.runNotActive) { clear(); return null }
              freshRun(); state.resumeOf = null
            } else {
              state.resumeNeeded = false
              costAsk?.start(state.limits)
            }
          }
          if (!state.pending.length) queue()

          if (!await persist(state) || !current()) return null
          if (!state.runId) {
            state.startBody ||= startBody(ask, uuid(), state.resumeOf)
            if (!await persist(state) || !current()) return null
            const started = await request('/agent-runs', state.startBody, access)
            if (!current()) return null
            const id = started?.run?.id
            if (typeof id !== 'string' || !UUID.test(id)) { clear(); return null }
            state.runId = id; state.limits = started.limits
            costAsk?.start(started.limits)
            if (!await persist(state)) return null
          }
          await flushAnswers(access)
          if (!state.runId) return null
          while (current()) {
            if (!state.pending.length) {
              if (!queue()) break
              if (!await persist(state) || !current()) return null
            }
            const answer = await request('/agent-runs/' + state.runId + '/turn', state.pending[0], access)
            if (!current()) return null
            if (!answer) { clear(); return null }
            if (answer[terminal]) {
              if (answer.runNotActive) { freshRun(); state.resumeOf = null; clear(); await persist(state); return null }
              const dropped = state.pending.shift()
              for (const event of dropped.events) state.refs.delete(event.usage_ref)
              state.queuedTotal -= dropped.events.reduce((n, e) => n + Number(e.cost_usd || 0), 0)
              let seq = state.seq
              state.pending.forEach(body => body.events.forEach(event => { event.seq = ++seq }))
              clear(); await persist(state); return null
            }
            const body = state.pending.shift()
            state.seq = body.events.at(-1).seq
            state.reportedTotal += body.events.reduce((n, e) => n + Number(e.cost_usd || 0), 0)
            state.remainingLikelyUsd = parsePrediction(answer.prediction)
            costAsk?.receive(answer.actions)
            if (!await persist(state)) return null
            onChange()
          }
          return state.remainingLikelyUsd
        } catch (_) { try { clear() } catch (_) {} return null }
      }
      chain = chain.then(send, send)
      state.chain = chain
      return chain
    },
  }
}
