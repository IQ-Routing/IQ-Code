import { pathIn, HELPER_PROCESS_ENV } from './traffic.js'
import { fileStoreTransaction } from './settings_store.js'
import { startBody, usageEvent, boundedRunRefs, RECENT_REFS } from './agent_runs.js'

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i

export function storedLimits(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  if (value._cost_ask === undefined) return {}
  const ask = value._cost_ask
  const threshold = ask?.threshold_usd
  if (!ask || typeof ask !== 'object' || Array.isArray(ask) ||
      !(typeof threshold === 'number' || typeof threshold === 'string' && /^(0|[1-9][0-9]*)(\.[0-9]{1,6})?$/.test(threshold)) ||
      !Number.isFinite(Number(threshold)) || Number(threshold) < 0 || Number(threshold) > 999999.999999) return null
  return { _cost_ask: { threshold_usd: threshold } }
}
export function agentRunPath(sid) {
  return typeof sid === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(sid) ? '.claude/iq/router/agent-run-' + sid + '.json' : null
}
export async function loadAgentRun(access, home, sid) {
  try {
    const path = agentRunPath(sid)
    if (!home || !path || !await access.exists(pathIn(home, path))) return null
    const text = await access.read(pathIn(home, path))
    if (typeof text !== 'string' || text.length > 1048576) return null
    const value = JSON.parse(text)
    if (![1, 2].includes(value.v) || !(value.runId === null || UUID.test(value.runId)) || !Number.isSafeInteger(value.seq) || value.seq < 0 ||
        !Number.isFinite(value.reportedTotal) || value.reportedTotal < 0 || !Array.isArray(value.pending) ||
        !Array.isArray(value.refs) || !value.refs.every(ref => typeof ref === 'string' && /^[A-Za-z0-9._:-]{1,64}$/.test(ref)) ||
        !Number.isFinite(value.queuedTotal) || value.queuedTotal < value.reportedTotal ||
        value.sessionTotal !== undefined && (!Number.isFinite(value.sessionTotal) || value.sessionTotal < 0)) return null
    value.limits = storedLimits(value.limits)


    const legacyBranches = Object.hasOwn(value, 'branches')
    delete value.branches
    for (const key of ['spendFloor', 'helperFloor', 'unreportedHistoricalUsd', 'historicalFloor']) {
      value[key] ??= 0
      if (!Number.isFinite(value[key]) || value[key] < 0) return null
    }
    if (value.finished !== undefined && typeof value.finished !== 'boolean') return null
    if (legacyBranches) {
      value.runId = null; value.seq = 0; value.pending = []; value.refs = []
      value.resumeOf = null; value.startBody = null
      value.spendFloor = value.sessionTotal || value.queuedTotal
      value.helperFloor = value.unreportedHelperUsd || 0
      value.reportedTotal = 0; value.queuedTotal = 0
    }
    value.ignoredRefs ||= []
    if (!Array.isArray(value.ignoredRefs) || !value.ignoredRefs.every(ref => typeof ref === 'string' && /^[A-Za-z0-9._:-]{1,64}$/.test(ref))) return null
    value.unreported_helper_calls ??= 0
    value.unreportedHelperUsd ??= 0
    if (!Number.isSafeInteger(value.unreported_helper_calls) || value.unreported_helper_calls < 0 ||
        !Number.isFinite(value.unreportedHelperUsd) || value.unreportedHelperUsd < 0) return null
    value.pending = value.pending.map(body => {
      if (!UUID.test(body.turn_id) || !Array.isArray(body.events) || body.events.length < 1 || body.events.length > 200) throw Error('invalid')
      const events = body.events.map(e => {
        if (!Number.isSafeInteger(e.seq) || e.seq <= 0) throw Error('invalid')
        if (e.kind !== 'usage_reported' || Object.hasOwn(e, 'branch_id')) throw Error('invalid')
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
    value.refs = boundedRunRefs({ refs: new Set(value.refs), pending: value.pending })
    value.ignoredRefs = value.ignoredRefs.slice(-RECENT_REFS)
    value.startBody = value.startBody ? startBody(value.startBody.ask, value.startBody.client_nonce, value.startBody.resume_of) : null
    value.resumeOf = UUID.test(value.resumeOf) ? value.resumeOf : null
    return value
  } catch (_) { return null }
}
export async function restoreAgentRun(state, access, home, sid, historyAvailable, historyUsd = 0) {
  const saved = await loadAgentRun(access, home, sid)
  if (saved) {
    for (const key of ['runId', 'seq', 'reportedTotal', 'queuedTotal', 'pending', 'limits', 'startBody', 'resumeOf', 'sessionTotal', 'unreported_helper_calls', 'unreportedHelperUsd', 'spendFloor', 'helperFloor', 'unreportedHistoricalUsd', 'historicalFloor', 'finished']) {
      if (saved[key] !== undefined) state[key] = saved[key]
    }
    state.ignoredRefs = new Set(saved.ignoredRefs)
    state.refs = new Set(saved.refs)
    if (state.finished) {
      state.spendFloor = state.sessionTotal || 0; state.helperFloor = state.unreportedHelperUsd || 0; state.historicalFloor = state.unreportedHistoricalUsd || 0
      state.runId = null; state.resumeOf = null; state.startBody = null; state.pending = []; state.refs.clear()
      state.seq = 0; state.reportedTotal = 0; state.queuedTotal = 0; state.finished = false
    }
    state.helperCallsBase = historyAvailable ? 0 : state.unreported_helper_calls || 0
    state.helperBase = historyAvailable ? 0 : state.unreportedHelperUsd || 0
    state.resumeNeeded = !!state.runId
    state.localBase = historyAvailable ? 0 : state.sessionTotal ?? state.queuedTotal
  }

  state.unreportedHistoricalUsd = (state.unreportedHistoricalUsd || 0) + Math.max(0, (Number(historyUsd) || 0) - (saved?.sessionTotal || 0))
}
export async function saveAgentRun(access, home, sid, state) {
  const path = agentRunPath(sid)
  if (!home || !path) return false
  const text = JSON.stringify({ v: 2, runId: state.runId, seq: state.seq, reportedTotal: state.reportedTotal,
    queuedTotal: state.queuedTotal, sessionTotal: state.sessionTotal, refs: boundedRunRefs(state), pending: state.pending, limits: storedLimits(state.limits),
    startBody: state.startBody, resumeOf: state.finished ? null : state.resumeOf, finished: state.finished === true, unreportedHistoricalUsd: state.unreportedHistoricalUsd || 0, historicalFloor: state.historicalFloor || 0, spendFloor: state.spendFloor || 0, helperFloor: state.helperFloor || 0,
    ignoredRefs: [...(state.ignoredRefs || [])].slice(-RECENT_REFS), unreported_helper_calls: state.unreported_helper_calls || 0, unreportedHelperUsd: state.unreportedHelperUsd || 0 })
  try {
    const common = { path, maxBytes: 1048576 }
    const old = await fileStoreTransaction(access, home, { ...common, op: 'snapshot' }, HELPER_PROCESS_ENV)
    const saved = await fileStoreTransaction(access, home, { ...common, op: 'compare', expectedVersion: old.version, text, backup: false }, HELPER_PROCESS_ENV)
    return saved?.committed === true
  } catch (_) { return false }
}
