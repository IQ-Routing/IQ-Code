import { sessionOutlook } from './goal.js'
import { newMeasuredLedger, addMeasured, measuredSnapshot } from './measured_cost.js'























export const COLD_GAP_MS = 3600 * 1000
export const HELPER_STALE_MS = 30 * 60 * 1000
export const ACTIVE_GAP_MS = 600 * 1000
export const PENDING_STALE_MS = 2 * 3600 * 1000
export const PROMPT_HISTORY_CAP = 20
const KEEP_RECENT = PROMPT_HISTORY_CAP
const MAX_INFLIGHT = 200
const MAX_HELPERS = 400



const HUMAN_KINDS = new Set(['composer', 'bridge', 'sdk'])
export const isHumanKind = (kind) => HUMAN_KINDS.has(kind)

export function newTracker() {
  return {
    goal: null,
    costCalls: [],
    costSources: new Map(),
    costSourcesMissing: new Map(),

    usd: 0,
    measured: newMeasuredLedger(),
    measuredStartMs: null,
    ownUsd: 0,
    calls: 0,
    mainCalls: 0,
    helperCalls: 0,
    helperUsd: 0,
    unpriced: 0,
    ownUnpriced: 0,
    advisorUnpriced: 0,
    activeMs: 0,
    lastCallMs: null,
    humanPrompts: 0,
    boot: null,

    lastMainEndMs: null,
    lastMainCtx: null,
    lastMainModel: null,
    lastMainModelClass: null,
    lastMainEffortClass: null,
    historyKnown: false,
    resumed: false,

    helpers: new Map(),
    subagentTotals: new Map(),
    omittedSubagents: false,

    segCount: 0,
    cur: null,
    recent: [],
    pending: null,
    inflight: new Map(),
    turnOpen: false,
  }
}

function newSegment(idx, nowMs, human) {
  return {
    idx,
    human,
    startMs: nowMs,
    k: 0,
    usd: 0,
    measured: newMeasuredLedger(),
    ownUsd: 0,
    unpriced: 0,
    advisorUnpriced: 0,
    mainCalls: 0,
    helperCalls: 0,
    startedHelpers: false,
    helperUsd: 0,
    lastEstimate: null,
    completed: false,
    usageIncomplete: false,
    ctx: null,
    mainModel: null,
    mainModelClass: null,
    mainEffortClass: null,
    anyModelClass: null,
    helperModelClass: null,
    helperEffortClass: null,
    pred0: null,
    ctx0: null,
    cold0: undefined,
    state0: null,
    pend: null,
    turns: 0,
    turnsDone: 0,
    helpersMax: 0,
    dirty: false,
    lastAborted: false,
    lastDurationMs: 0,
    rowsWritten: 0,
  }
}


export function aliveHelpers(T, nowMs) {
  let n = 0
  for (const h of T.helpers.values()) if (!h.done && nowMs - h.lastMs <= HELPER_STALE_MS) n += 1
  return n
}


export function coldFlag(T, nowMs) {
  if (T.lastMainEndMs !== null) return nowMs - T.lastMainEndMs > COLD_GAP_MS
  if (T.historyKnown) return undefined
  return true
}







export function noteSubmit(T, a) {
  if (!isHumanKind(a.kind)) return null
  const pend = { ms: a.nowMs, chars: a.chars, state0: null, pred0: null, filled: false }
  T.pending = pend
  return pend
}



export function fillSubmit(T, pend, a) {
  if (!pend || pend.filled) return false
  pend.filled = true
  pend.state0 = a.state0 || null
  pend.pred0 = a.pred0 || null
  const segs = T.cur ? T.recent.concat([T.cur]) : T.recent
  for (const seg of segs) {
    if (seg.pend !== pend) continue
    seg.pred0 = pend.pred0
    seg.state0 = pend.state0
    seg.ctx0 = pend.state0 && pend.state0.ctx_tokens !== undefined ? pend.state0.ctx_tokens : null
    seg.cold0 = pend.state0 ? pend.state0.cold_start : undefined
    if (pend.state0 && !seg.mainModelClass) seg.mainModelClass = pend.state0.model_class || null
    if (pend.state0 && !seg.mainEffortClass) seg.mainEffortClass = pend.state0.effort_class || null
  }
  return true
}


export function dropPending(T, pend) {
  if (pend === undefined || T.pending === pend) T.pending = null
}

function closeSegment(T, seg) {
  T.recent.push(seg)
  if (T.recent.length > KEEP_RECENT) T.recent.shift()
}

function startSegment(T, nowMs, pending) {
  if (T.cur) closeSegment(T, T.cur)
  const human = pending !== null
  if (human) T.humanPrompts += 1
  T.segCount += 1
  const seg = newSegment(human ? T.humanPrompts : 0, nowMs, human)
  if (pending) {
    seg.pend = pending
    seg.pred0 = pending.pred0 || null
    seg.state0 = pending.state0 || null
    seg.ctx0 = pending.state0 && pending.state0.ctx_tokens !== undefined ? pending.state0.ctx_tokens : null
    seg.cold0 = pending.state0 ? pending.state0.cold_start : undefined
    seg.mainModelClass = pending.state0 ? pending.state0.model_class || null : null
    seg.mainEffortClass = pending.state0 ? pending.state0.effort_class || null : null
  }
  T.cur = seg
  return seg
}


function bindPending(T, nowMs) {
  const p = T.pending
  if (p === null) return false
  T.pending = null
  if (nowMs - p.ms > PENDING_STALE_MS) return false
  startSegment(T, nowMs, p)
  return true
}


export function onTurnStart(T, a) {
  let isNew = bindPending(T, a.nowMs)
  if (T.cur === null) {
    startSegment(T, a.nowMs, null)
    isNew = true
  }
  T.cur.turns += 1
  T.cur.completed = false
  T.turnOpen = true
  return { seg: T.cur, isNew }
}


function pruneHelpers(T, nowMs) {
  for (const [id, h] of T.helpers) {
    if (h.done || nowMs - h.lastMs > HELPER_STALE_MS) T.helpers.delete(id)
  }
}


export function onStepStart(T, a) {
  T.inflight.set(a.key, { agentId: a.agentId || null, ms: a.nowMs })
  if (T.inflight.size > MAX_INFLIGHT) T.inflight.delete(T.inflight.keys().next().value)
  if (a.agentId) {
    let h = T.helpers.get(a.agentId)
    if (!h) {
      if (T.helpers.size >= MAX_HELPERS) pruneHelpers(T, a.nowMs)
      h = { home: T.cur ? T.cur.idx : 0, homeSeg: T.cur, firstMs: a.nowMs, lastMs: a.nowMs, done: false }
      T.helpers.set(a.agentId, h)
      if (h.homeSeg) h.homeSeg.startedHelpers = true
    } else {
      h.done = false
      h.lastMs = a.nowMs
    }
    if (T.cur) T.cur.helpersMax = Math.max(T.cur.helpersMax, aliveHelpers(T, a.nowMs))
    return
  }
  bindPending(T, a.nowMs)
  if (T.cur === null) startSegment(T, a.nowMs, null)
  const seg = T.cur
  T.turnOpen = true
  seg.completed = false

  if (a.model) {
    seg.mainModel = a.model
    seg.mainModelClass = a.modelClass || seg.mainModelClass
    T.lastMainModel = a.model
    T.lastMainModelClass = a.modelClass || T.lastMainModelClass
  }
  if (a.effort !== undefined && a.effort !== null) {
    const ec = a.effortClass || 'unknown'
    seg.mainEffortClass = ec
    T.lastMainEffortClass = ec
  }
}





export function onStepEnd(T, a) {
  T.inflight.delete(a.key)
  if (a.agentId) {
    const h = T.helpers.get(a.agentId)
    if (h) h.lastMs = a.nowMs
  }
  if (!a.hasUsage || !a.price) return { counted: false, seg: T.cur }
  let seg
  if (a.agentId) {
    const h = T.helpers.get(a.agentId)
    seg = (h && h.homeSeg) || T.cur
  } else seg = T.cur
  if (seg === null) seg = startSegment(T, a.nowMs, null)
  const source = a.agentId || 'main'
  const binding = T.costSources.get(source)
  seg = binding?.seg || seg
  T.costCalls.push({ ...a, source, agentId: a.agentId || null, seg, rec: Object.hasOwn(a, 'rec') ? a.rec : binding?.rec ?? null, transcript: false })
  if (a.measured) {
    addMeasured(T.measured, a.measured)
    addMeasured(seg.measured, a.measured)
    if (T.measuredStartMs === null) T.measuredStartMs = a.nowMs
  }
  seg.k += 1
  if (a.usageComplete === false) seg.usageIncomplete = true


  const dollars = Number.isFinite(a.price.usd) ? a.price.usd : 0
  const own = Number.isFinite(a.price.own) ? a.price.own : dollars
  const partial = !a.price.priced || a.price.partial === true
  const advisor = Number.isInteger(a.price.advisor) && a.price.advisor > 0 ? a.price.advisor : 0
  seg.usd += dollars
  seg.ownUsd += own
  seg.advisorUnpriced += advisor
  if (partial) seg.unpriced += 1
  seg.ctx = a.price.context
  seg.anyModelClass = a.modelClass || seg.anyModelClass
  seg.dirty = true
  if (a.agentId) {
    seg.helperCalls += 1
    seg.helperUsd += dollars
    T.helperUsd += dollars
    let total = T.subagentTotals.get(a.agentId)
    if (!total) {
      if (T.subagentTotals.size >= MAX_HELPERS) {
        T.subagentTotals.delete(T.subagentTotals.keys().next().value)
        T.omittedSubagents = true
      }
      total = { id: a.agentId, usd: 0, calls: 0, unpriced: 0 }
      T.subagentTotals.set(a.agentId, total)
    }
    total.usd += dollars
    total.calls += 1
    if (partial) total.unpriced += 1
    seg.helperModelClass = a.modelClass || seg.helperModelClass
    if (a.effort !== undefined && a.effort !== null) seg.helperEffortClass = a.effortClass || 'unknown'
    T.helperCalls += 1
  } else {
    seg.mainCalls += 1
    seg.mainModel = a.model || seg.mainModel
    seg.mainModelClass = a.modelClass || seg.mainModelClass
    if (a.effort !== undefined && a.effort !== null) seg.mainEffortClass = a.effortClass || 'unknown'
    T.lastMainEndMs = a.nowMs
    T.lastMainCtx = Number.isFinite(a.mainCtx) ? a.mainCtx : a.price.context
    T.lastMainModel = a.model || T.lastMainModel
    T.lastMainModelClass = a.modelClass || T.lastMainModelClass
    if (a.effort !== undefined && a.effort !== null) T.lastMainEffortClass = a.effortClass || 'unknown'
    T.mainCalls += 1
  }

  T.calls += 1
  T.usd += dollars
  T.ownUsd += own
  T.advisorUnpriced += advisor
  if (partial) T.unpriced += 1
  if (!a.price.priced) T.ownUnpriced += 1
  if (T.lastCallMs !== null && a.nowMs - T.lastCallMs <= ACTIVE_GAP_MS) T.activeMs += Math.max(a.nowMs - T.lastCallMs, 0)
  T.lastCallMs = a.nowMs
  return { counted: true, seg }
}



export function getCostSourceCalls(T, source) { return T.costCalls.filter((call) => call.source === source) }

export function getCostCalls(T) {


  const sourceStarts = new Map()
  for (const call of T.costCalls) {
    const ms = Number.isFinite(call.sourceStartMs) ? call.sourceStartMs : call.nowMs
    sourceStarts.set(call.source, Math.min(sourceStarts.get(call.source) ?? Infinity, ms ?? Infinity))
  }
  const rank = (a, b) => (sourceStarts.get(a.source) - sourceStarts.get(b.source)) ||
    String(a.sourcePath || a.source).localeCompare(String(b.sourcePath || b.source))
  const owners = new Map()
  for (const call of T.costCalls) {
    if (!call.messageId) continue
    const owner = owners.get(call.messageId)
    if (!owner || rank(call, owner) < 0) owners.set(call.messageId, call)
  }
  return T.costCalls.filter((call) => !call.messageId || owners.get(call.messageId) === call)
}

export function getCostMissingScopes(T) {
  return [...T.costSourcesMissing].map(([source, scope]) => ({ source,
    segments: [...scope.segments], recs: [...scope.recs], ranges: scope.ranges.slice() }))
}

export function bindCostSource(T, agentId, { seg = T.cur, rec = null } = {}) {
  if (!agentId) return null
  let binding = T.costSources.get(agentId)
  if (!binding) {
    binding = { seg, rec }
    T.costSources.set(agentId, binding)
  } else {
    if (!binding.rec && rec) binding.rec = rec
    if (!binding.seg && seg) binding.seg = seg
  }
  if (binding.seg) binding.seg.startedHelpers = true
  return binding
}

const COST_FIELDS = ['usd', 'ownUsd', 'unpriced', 'advisorUnpriced', 'mainCalls', 'helperCalls', 'helperUsd']

function rebuildCostTotals(T) {
  const segments = new Set(T.recent.concat(T.cur ? [T.cur] : [], T.costCalls.map((c) => c.seg)).filter(Boolean))
  for (const seg of segments) {
    for (const key of COST_FIELDS) seg[key] = 0
    seg.k = 0
    seg.measured = newMeasuredLedger()
    seg.usageIncomplete = false
  }
  for (const key of COST_FIELDS) T[key] = 0
  T.calls = 0
  T.ownUnpriced = 0
  T.measured = newMeasuredLedger()
  T.measuredStartMs = null
  T.subagentTotals = new Map()
  T.omittedSubagents = false

  const boot = T.boot
  if (boot) {
    T.usd = T.ownUsd = Number(boot.usd) || 0
    T.calls = Number(boot.calls) || 0
    T.mainCalls = Number(boot.mainCalls) || 0
    T.helperCalls = Number(boot.helperCalls) || 0
    T.unpriced = T.ownUnpriced = Number(boot.unpriced) || 0
    addMeasured(T.measured, { paid_usd: T.usd, baseline_usd: null, saved_usd: null,
      rebuild_debit_usd: null, model: 'mixed', effort: null, named_model: null, named_effort: null,
      usage: {}, complete: false, paid_complete: !T.unpriced, missing: ['historical_baseline'], skipped: true })
  }
  for (const call of getCostCalls(T).sort((a, b) => a.nowMs - b.nowMs)) {
    const seg = call.seg
    const dollars = Number.isFinite(call.price?.usd) ? call.price.usd : 0
    const own = Number.isFinite(call.price?.own) ? call.price.own : dollars
    const partial = !call.price?.priced || call.price.partial === true
    const advisor = Number.isInteger(call.price?.advisor) && call.price.advisor > 0 ? call.price.advisor : 0
    T.calls += 1
    if (seg) seg.k += 1
    for (const target of seg ? [T, seg] : [T]) {
      target.usd += dollars
      target.ownUsd += own
      target.advisorUnpriced += advisor
      if (partial) target.unpriced += 1
      if (call.measured) addMeasured(target.measured, call.measured)
      if (call.agentId) { target.helperCalls += 1; target.helperUsd += dollars }
      else target.mainCalls += 1
    }
    if (call.measured && (T.measuredStartMs === null || call.nowMs < T.measuredStartMs)) T.measuredStartMs = call.nowMs
    if (!call.price?.priced) T.ownUnpriced += 1
    if (call.agentId) {
      let total = T.subagentTotals.get(call.agentId)
      if (!total) {
        if (T.subagentTotals.size >= MAX_HELPERS) {
          T.subagentTotals.delete(T.subagentTotals.keys().next().value)
          T.omittedSubagents = true
        }
        total = { id: call.agentId, usd: 0, calls: 0, unpriced: 0 }
        T.subagentTotals.set(call.agentId, total)
      }
      total.usd += dollars
      total.calls += 1
      if (partial) total.unpriced += 1
    }
    if (!seg) continue
    if (call.usageComplete === false) seg.usageIncomplete = true
    seg.ctx = call.price?.context ?? seg.ctx
    seg.anyModelClass = call.modelClass || seg.anyModelClass
    seg.dirty = true
    if (call.agentId) {
      seg.helperModelClass = call.modelClass || seg.helperModelClass
      if (call.effort !== undefined && call.effort !== null) seg.helperEffortClass = call.effortClass || 'unknown'
    } else {
      seg.mainModel = call.model || seg.mainModel
      seg.mainModelClass = call.modelClass || seg.mainModelClass
      if (call.effort !== undefined && call.effort !== null) seg.mainEffortClass = call.effortClass || 'unknown'
    }
  }
  if (T.costSourcesMissing.size) {
    T.measured.paid_complete = false
    T.measured.complete = false
    T.measured.saved_usd = null
    T.measured.baseline_usd = null
    T.measured.percent = null
    T.measured.missing = [...new Set(T.measured.missing.concat('transcript_usage'))]
    for (const scope of T.costSourcesMissing.values()) {
      for (const home of scope.segments) {
        home.usageIncomplete = true
        home.measured.paid_complete = false
        home.measured.complete = false
        home.measured.saved_usd = null
        home.measured.baseline_usd = null
        home.measured.percent = null
        home.measured.missing = [...new Set(home.measured.missing.concat('transcript_usage'))]
      }
    }
  }
}

export function markCostSourceMissing(T, source = 'main', options = {}) {
  const scope = { segments: new Set(options.segments || []), recs: new Set(options.recs || []), ranges: options.ranges || [] }
  if (options.seg) scope.segments.add(options.seg)
  if (options.rec) scope.recs.add(options.rec)
  const scoped = Object.keys(options).length > 0
  if (!scoped && source !== 'main') {
    const binding = T.costSources.get(source)
    if (binding?.seg) scope.segments.add(binding.seg)
    else if (T.cur) scope.segments.add(T.cur)
    if (binding?.rec) scope.recs.add(binding.rec)
  }
  const segmentSelectors = new Set(scope.segments), recordSelectors = new Set(scope.recs)
  for (const call of T.costCalls) {
    if (call.source !== source) continue
    const inRange = scope.ranges.some(({ startMs = -Infinity, endMs = Infinity }) => call.nowMs >= startMs && call.nowMs < endMs)
    const inSegment = !scope.ranges.length && !recordSelectors.size && segmentSelectors.has(call.seg)
    if (inRange || inSegment || recordSelectors.has(call.rec)) {
      if (call.seg) scope.segments.add(call.seg)
      if (call.rec) scope.recs.add(call.rec)
    }
  }
  T.costSourcesMissing.set(source, scope)
  rebuildCostTotals(T)
}

export function reconcileCostCalls(T, { source = 'main', agentId = null, calls = [], nowMs, rec = null } = {}) {
  source = agentId || source
  if (calls === null) { markCostSourceMissing(T, source); return [] }
  T.costSourcesMissing.delete(source)
  const helperId = source === 'main' ? null : (agentId || source)
  const previous = T.costCalls.filter((c) => c.source === source)
  const previousByKey = new Map(previous.map(call => [call.key, call]))
  const binding = helperId ? bindCostSource(T, helperId, { rec }) : null
  const knownSegments = [...new Set(T.recent.concat(T.cur ? [T.cur] : [], previous.map((c) => c.seg)).filter(Boolean))]
    .sort((a, b) => a.startMs - b.startMs)
  const containingSegment = (ms) => {
    if (!Number.isFinite(ms) || !Number.isFinite(nowMs) || ms > nowMs) return null
    let lo = 0, hi = knownSegments.length
    while (lo < hi) {
      const mid = (lo + hi) >>> 1
      if (knownSegments[mid].startMs <= ms) lo = mid + 1
      else hi = mid
    }
    return knownSegments[lo - 1] || null
  }
  const matched = new Set()
  const replacements = calls.map((call, i) => {
    const old = call.key ? previousByKey.get(call.key) : previous[i]
    if (old) matched.add(old)
    const ms = Number.isFinite(call.ms) ? call.ms : Number.isFinite(call.nowMs) ? call.nowMs : old?.nowMs ?? nowMs
    const seg = old && Object.hasOwn(old, 'seg') ? old.seg : Object.hasOwn(call, 'seg') ? call.seg :
      helperId ? binding?.seg ?? null : containingSegment(Number.isFinite(call.ms) ? call.ms : call.nowMs)
    const record = old && Object.hasOwn(old, 'rec') ? old.rec : Object.hasOwn(call, 'rec') ? call.rec :
      helperId ? binding?.rec ?? rec : null
    return { ...old, ...call, source, agentId: helperId,
      key: call.key || old?.key || `${source}:${i}`,
      nowMs: ms, seg, rec: record, hasUsage: true, transcript: true }
  })


  const tail = previous.filter(call => !matched.has(call))
  if (tail.length) T.costSourcesMissing.set(source, {
    segments: new Set(tail.map((c) => c.seg).filter(Boolean)),
    recs: new Set(tail.map((c) => c.rec).filter(Boolean)), ranges: [] })
  T.costCalls = T.costCalls.filter((c) => c.source !== source).concat(replacements, tail)
  rebuildCostTotals(T)
  return replacements
}



export const forecastSpend = (T) => (Number.isFinite(T.ownUsd) ? T.ownUsd : T.usd)
export const forecastUnpriced = (T) => (Number.isFinite(T.ownUnpriced) ? T.ownUnpriced : T.unpriced)


export function onTurnComplete(T, a) {
  if (a.agentId) {
    const h = T.helpers.get(a.agentId)
    if (h) {
      h.done = true
      h.outcome = a.isAborted ? 'cancelled' : a.isError ? 'failed' : 'success'
      h.lastMs = a.nowMs
    }
    return { isMain: false, seg: null }
  }
  T.turnOpen = false
  const seg = T.cur
  if (seg) {
    seg.completed = true
    seg.turnsDone += 1
    seg.lastAborted = !!a.isAborted
    seg.lastDurationMs = Number(a.durationMs) || 0
    seg.dirty = true
  }
  return { isMain: true, seg }
}





export function finishedPromptSeries(T) {
  if (!T.measured) return []
  const segments = new Set([...(T.recent || []), T.cur, ...(T.costCalls || []).map((c) => c.seg)].filter(Boolean))
  const boot = Array.isArray(T.boot?.promptSeries) ? T.boot.promptSeries : []
  const offset = Number(T.boot?.humanPrompts) || 0
  return boot.concat([...segments].filter((s) => s.human && s.completed && s.measured?.calls > 0 && s.measured.paid_complete !== false)
    .sort((a, b) => a.idx - b.idx).map((s) => [s.idx + offset, s.measured.paid_usd, s.startedHelpers === true || s.helperCalls > 0]))
}

export function sessionMeter(meter, T, nowMs = Date.now()) {
  const series = finishedPromptSeries(T)
  const goalOutlook = T.measured ? sessionOutlook({ goal: T.goal, measured: { ...T.measured, elapsed_ms: T.activeMs, paid_complete: T.measured.paid_complete && !(T.resumed && !T.boot) }, series, nowMs, floor: T.resumed && !T.boot }) : null
  const row = (s) => ({ idx: s.idx, at_ms: s.startMs, usd: s.measured?.calls > 0 ? s.measured.paid_usd : s.usd, calls: s.k,
    helper_usd: s.helperUsd, helper_calls: s.helperCalls, unpriced: s.unpriced, advisorUnpriced: s.advisorUnpriced,
    completed: s.completed, estimate: s.lastEstimate ? { ...s.lastEstimate } : null })
  const segments = T.cur ? (T.recent || []).concat([T.cur]) : (T.recent || [])
  const prompts = segments.filter((s) => s.human).slice(-PROMPT_HISTORY_CAP).reverse().map(row)
  const last = !T.turnOpen && !T.pending && T.cur && T.cur.human && T.cur.completed ? row(T.cur) : null
  return { ...meter, prompt: meter.prompt ? { ...meter.prompt, measured: T.cur?.measured ? measuredSnapshot(T.cur.measured) : null,
    spend_usd: T.cur?.measured?.calls > 0 ? T.cur.measured.paid_usd : meter.prompt.spend_usd, helper_usd: T.cur ? T.cur.helperUsd : 0,
    helper_calls: T.cur ? T.cur.helperCalls : 0, unpriced: T.cur ? T.cur.unpriced : 0, advisorUnpriced: T.cur ? T.cur.advisorUnpriced : 0 } : null,



    session: { ...meter.session, prompt_series: series, goal_outlook: goalOutlook, usd: T.measured?.calls > 0 ? T.measured.paid_usd : meter.session?.usd, prompts, last_prompt: last, measured: T.measured?.calls > 0 ? { ...measuredSnapshot(T.measured), started_at_ms: T.measuredStartMs, elapsed_ms: T.activeMs, paid_complete: T.measured.paid_complete && !(T.resumed && !T.boot),
      rows: segments.filter((s) => s.measured?.calls > 0).slice(-PROMPT_HISTORY_CAP).reverse()
        .map((s) => ({ idx: s.idx, at_ms: s.startMs, completed: s.completed, ...measuredSnapshot(s.measured) })) } : null, unpriced: T.unpriced, advisorUnpriced: T.advisorUnpriced, resumed: T.resumed === true && !T.boot,
      subagents: [...(T.subagentTotals?.values() || [])].map((s) => ({ ...s })), omitted_subagents: T.omittedSubagents } }
}








export function applyBootstrap(T, boot) {
  if (!boot || T.boot) return false
  T.boot = boot
  T.historyKnown = true
  addMeasured(T.measured, { paid_usd: Number(boot.usd) || 0, baseline_usd: null, saved_usd: null, rebuild_debit_usd: null,
    model: 'mixed', effort: null, named_model: null, named_effort: null, usage: {}, complete: false,
    paid_complete: !(Number(boot.unpriced) > 0), missing: ['historical_baseline'], skipped: true })
  T.usd += Number(boot.usd) || 0
  T.ownUsd += Number(boot.usd) || 0
  T.calls += Number(boot.calls) || 0
  T.mainCalls += Number(boot.mainCalls) || 0
  T.helperCalls += Number(boot.helperCalls) || 0
  T.unpriced += Number(boot.unpriced) || 0
  T.ownUnpriced += Number(boot.unpriced) || 0
  T.activeMs += Number(boot.activeMs) || 0
  if (typeof boot.lastMainEndMs === 'number' && (T.lastMainEndMs === null || boot.lastMainEndMs > T.lastMainEndMs)) T.lastMainEndMs = boot.lastMainEndMs
  if (T.lastMainCtx === null && typeof boot.lastMainCtx === 'number') T.lastMainCtx = boot.lastMainCtx
  if (T.lastMainModel === null && boot.lastMainModel) T.lastMainModel = boot.lastMainModel
  if (T.lastMainModelClass === null && boot.lastMainModelClass) T.lastMainModelClass = boot.lastMainModelClass
  if (T.lastMainEffortClass === null && boot.lastMainEffortClass) T.lastMainEffortClass = boot.lastMainEffortClass
  return true
}


export function dirtySegments(T) {
  const out = []
  for (const s of T.recent) if (s.dirty) out.push(s)
  if (T.cur && T.cur.dirty) out.push(T.cur)
  return out
}
