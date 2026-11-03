import { pathIn, HELPER_PROCESS_ENV } from './traffic.js'
import { fileStoreTransaction } from './settings_store.js'
import { startBody, usageEvent } from './agent_runs.js'

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
export function agentRunPath(sid) {
  return typeof sid === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(sid) ? '.claude/iq/router/agent-run-' + sid + '.json' : null
}
export async function loadAgentRun(access, home, sid) {
  try {
    const path = agentRunPath(sid)
    if (!home || !path) return null
    const text = await access.read(pathIn(home, path))
    if (typeof text !== 'string' || text.length > 1048576) return null
    const value = JSON.parse(text)
    if (value.v !== 1 || !(value.runId === null || UUID.test(value.runId)) || !Number.isSafeInteger(value.seq) || value.seq < 0 ||
        !Number.isFinite(value.reportedTotal) || value.reportedTotal < 0 || !Array.isArray(value.pending) ||
        !Array.isArray(value.refs) || !value.refs.every(ref => typeof ref === 'string' && /^[A-Za-z0-9._:-]{1,64}$/.test(ref)) ||
        !Number.isFinite(value.queuedTotal) || value.queuedTotal < value.reportedTotal ||
        value.sessionTotal !== undefined && (!Number.isFinite(value.sessionTotal) || value.sessionTotal < 0)) return null
    value.pending = value.pending.map(body => {
      if (!UUID.test(body.turn_id) || !Array.isArray(body.events) || body.events.length < 1 || body.events.length > 200) throw Error('invalid')
      const events = body.events.map(e => {
        if (!Number.isSafeInteger(e.seq) || e.seq <= 0) throw Error('invalid')
        const row = usageEvent({ model: e.model, paid_usd: Number(e.cost_usd), carriedOver: e.usage_ref?.startsWith('carried-over.'),
          usage: { input: e.input_tokens, output: e.output_tokens, thinking: e.thinking_tokens, cache_read: e.cache_read_tokens,
            cache_write_5m: e.cache_write_tokens, cache_write_1h: 0 } }, e.seq, e.usage_ref)
        if (!row) throw Error('invalid')
        return row
      })
      const clean = { turn_id: body.turn_id, want_action: true, events }
      if (new TextEncoder().encode(JSON.stringify(clean)).length > 65536) throw Error('invalid')
      return clean
    })
    value.startBody = value.startBody ? startBody(value.startBody.ask, value.startBody.client_nonce, value.startBody.resume_of) : null
    value.resumeOf = UUID.test(value.resumeOf) ? value.resumeOf : null
    return value
  } catch (_) { return null }
}
export async function restoreAgentRun(state, access, home, sid, historyAvailable) {
  const saved = await loadAgentRun(access, home, sid)
  if (saved) {
    for (const key of ['runId', 'seq', 'reportedTotal', 'queuedTotal', 'pending', 'limits', 'startBody', 'resumeOf', 'sessionTotal']) {
      if (saved[key] !== undefined) state[key] = saved[key]
    }
    state.refs = new Set(saved.refs)
    state.resumeNeeded = !!state.runId
    state.localBase = historyAvailable ? 0 : state.sessionTotal ?? state.queuedTotal
  }
}
export async function saveAgentRun(access, home, sid, state) {
  const path = agentRunPath(sid)
  if (!home || !path) return false
  const text = JSON.stringify({ v: 1, runId: state.runId, seq: state.seq, reportedTotal: state.reportedTotal,
    queuedTotal: state.queuedTotal, sessionTotal: state.sessionTotal, refs: state.pending.flatMap(body => body.events.map(event => event.usage_ref)), pending: state.pending, limits: state.limits,
    startBody: state.startBody, resumeOf: state.resumeOf })
  try {
    const common = { path, maxBytes: 1048576 }
    const old = await fileStoreTransaction(access, home, { ...common, op: 'snapshot' }, HELPER_PROCESS_ENV)
    const saved = await fileStoreTransaction(access, home, { ...common, op: 'compare', expectedVersion: old.version, text, backup: false }, HELPER_PROCESS_ENV)
    return saved?.committed === true
  } catch (_) { return false }
}
