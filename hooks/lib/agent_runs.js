
import { baseUrl } from './iq_client.js'
import { VERSION } from './pins.js'
import { randomUuid } from './outcome_buffer.js'

export const AGENT_RUN_TIMEOUT_MS = 10000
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
  state.reportedTotal ||= 0; state.queuedTotal ||= 0
  let latest = null
  let failures = 0
  const failed = () => { if (++failures >= 3) costAsk?.failOpen() }
  const freshRun = () => {
    state.resumeOf = state.runId
    state.runId = null; state.startBody = null; state.seq = 0; state.pending.length = 0
    state.resumeNeeded = false; state.refs.clear(); state.reportedTotal = 0; state.queuedTotal = 0
    answers.clear(); costAsk?.resetRun()
  }
  const live = () => !state.disabled && allowed() === true
  const clear = () => { state.remainingLikelyUsd = null; onChange() }
  async function request(path, body, access, statusOnly = false, resume = false) {
    let timer
    try {
      if (!live() || !body || typeof access.key !== 'string' || !access.key.trim()) return null
      const base = baseUrl(access.base, access.dev)
      if (!base) return null
      const timeout = new Promise(resolve => { timer = later(AGENT_RUN_TIMEOUT_MS, () => resolve(null)) })
      const response = Promise.resolve().then(() => live() ? fetch(base + path, {
        method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json',
          authorization: 'Bearer ' + access.key.trim() }, body: JSON.stringify(body),
      }) : null).then(res => {

        if (res?.status === 404 && !statusOnly && !resume) { state.disabled = true; costAsk?.close(); clear() }
        return res
      }).catch(() => null)
      const res = await Promise.race([response, timeout])
      if (res?.skipped) return null
      if (!res || res.status >= 500) { failed(); return null }
      if (res.status >= 400 && res.status < 500 && ![408, 429].includes(res.status)) {
        failures = 0
        let data = null
        try { if (typeof res.text === 'string' && res.text.length <= 65536) data = JSON.parse(res.text) } catch (_) {}
        return { [terminal]: true, runNotActive: resume && res.status === 404 || [data?.error?.code, data?.detail?.code, data?.code].includes('run_not_active') }
      }
      if (!live() || res.status < 200 || res.status >= 300) { failed(); return null }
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
  return {
    answer(id, code, access) {
      if (!UUID.test(id) || !['approve', 'deny'].includes(code) || !state.runId || !live()) return Promise.resolve(null)
      answers.set(id, code)
      return flushAnswers(access)
    },

    stop({ enabled, measured, calls, total, ask, onQueued = () => {}, ...access }) {
      if (enabled !== true || !live()) return Promise.resolve(null)
      const legacyRef = calls === undefined ? uuid() : null
      if (calls === undefined && !usageEvent(measured, 1, legacyRef)) return Promise.resolve(null)
      const snapshot = { calls: calls ?? [{ ...measured, usage_ref: legacyRef }],
        total: total ?? state.queuedTotal + (measured?.paid_usd || 0) }
      const send = async () => {
        try {
          if (!live()) return null
          latest = snapshot
          state.sessionTotal = Math.max(state.sessionTotal || 0, snapshot.total)
          const queue = () => {
            const events = []
            let nextSeq = state.seq + state.pending.reduce((n, body) => n + body.events.length, 0)
            let added = 0
            for (const row of latest.calls) {
              if (state.refs.has(row.usage_ref)) continue
              const event = usageEvent(row, nextSeq + 1, row.usage_ref)
              if (!event) continue
              if (Number(event.cost_usd) > Math.max(0, latest.total - state.queuedTotal - added) + 0.000001) continue
              nextSeq++; events.push(event); added += Number(event.cost_usd)
            }

            const missing = Math.max(0, latest.total - state.queuedTotal - added)
            if (missing >= 0.000001) {
              const ref = 'carried-over.' + uuid()
              events.unshift(usageEvent({ model: 'carried-over', paid_usd: missing, carriedOver: true }, 0, ref))
            }
            const first = state.seq + state.pending.reduce((n, body) => n + body.events.length, 0)
            events.forEach((event, i) => { event.seq = first + i + 1 })

            const bodies = splitUsageEvents(events, uuid).slice(0, Math.max(0, 8 - state.pending.length))
            state.pending.push(...bodies)
            const queued = bodies.flatMap(body => body.events)
            for (const event of queued) state.refs.add(event.usage_ref)
            if (queued.length) {
              state.queuedTotal += queued.reduce((n, e) => n + Number(e.cost_usd), 0)
              onQueued()
            }
            return queued.length
          }
          if (state.resumeNeeded && state.runId) {
            const resumed = await request('/agent-runs/' + state.runId + '/resume',
              { planned_keys: ['0'.repeat(64)] }, access, false, true)
            if (!resumed) { clear(); return null }
            if (resumed[terminal]) {
              if (!resumed.runNotActive) { clear(); return null }
              freshRun()
            } else {
              state.resumeNeeded = false
              costAsk?.start(state.limits)
            }
          }
          queue()

          if (!await persist(state) || !live()) return null
          if (!state.runId) {
            state.startBody ||= startBody(ask, uuid(), state.resumeOf)
            if (!await persist(state) || !live()) return null
            const started = await request('/agent-runs', state.startBody, access)
            const id = started?.run?.id
            if (typeof id !== 'string' || !UUID.test(id)) { clear(); return null }
            state.runId = id; state.limits = started.limits
            costAsk?.start(started.limits)
            if (!await persist(state)) return null
          }
          await flushAnswers(access)
          if (!state.runId) return null
          while (live()) {
            if (!state.pending.length) {
              if (!queue()) break
              if (!await persist(state) || !live()) return null
            }
            const answer = await request('/agent-runs/' + state.runId + '/turn', state.pending[0], access)
            if (!answer) { clear(); return null }
            if (answer[terminal]) {
              if (answer.runNotActive) { freshRun(); clear(); await persist(state); return null }
              const dropped = state.pending.shift()
              for (const event of dropped.events) state.refs.delete(event.usage_ref)
              state.queuedTotal -= dropped.events.reduce((n, e) => n + Number(e.cost_usd), 0)
              let seq = state.seq
              state.pending.forEach(body => body.events.forEach(event => { event.seq = ++seq }))
              clear(); await persist(state); return null
            }
            const body = state.pending.shift()
            state.seq = body.events.at(-1).seq
            state.reportedTotal += body.events.reduce((n, e) => n + Number(e.cost_usd), 0)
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
