


























import { NAME, VERSION, CARD_FILE, PIN_CARD, DATA_DIR, MAX_ERRORS, ERROR_LOG_CAP, LOG_PART_CAP, LOG_MAX_PARTS } from './lib/pins.js'
import * as State from './lib/state.js'
import { SAVINGS_MODES_ENABLED, USAGE_REPORTS_ENABLED, LIMIT_AWARE_ENABLED } from './lib/usage_flags.js'
import * as UsageFlags from './lib/usage_flags.js'
import { newOutcomeBuffer, billingOf } from './lib/outcome_buffer.js'
import { NOTICE_AT_PROMPT, SHARING_REFUSED_TEXT, noticesFor, parseSeen, seenText, unseen, markSeen } from './lib/data_notices.js'
import { newUsageReportClient } from './lib/usage_report.js'
import { newUsageSession } from './lib/usage_session.js'
import { newLimitState, readLimitAuth } from './lib/limit_state.js'
import { turnBillingMode, modelFamily, limitsBlock } from './lib/limits.js'
import { FORCE_SERVER } from './lib/runtime_mode.js'
import { SUB_TEXT, readAliasHost, resolveBase } from './lib/subagents.js'
import { makePricer, booked, advisorCallsIn, mainPass, latestCacheWriteTtlMs, modelClass, effortClass } from './lib/pricing.js'
import {
  newTracker,
  bindCostSource, getCostCalls, getCostSourceCalls, getCostMissingScopes, reconcileCostCalls, markCostSourceMissing,
  noteSubmit,
  fillSubmit,
  dropPending,
  onTurnStart,
  onStepStart,
  onStepEnd,
  onTurnComplete,
  applyBootstrap,
  dirtySegments,
  isHumanKind,
  sessionMeter,
} from './lib/tracker.js'
import { sessionDisplayLines, measuredSpendLine, estimatedSavingsText, SAVINGS_NOTE, NOTICE, noUsageLine } from './lib/format.js'
import { bytesFromBase64, sha256Hex, utf8, dayOf, isoOf, tailLines, mergeRows } from './lib/util.js'
import { meterView, noteSeries } from './lib/meterview.js'
import * as TaskState from './lib/task_state.js'
import { writeSessionStore } from './lib/session_store.js'
import { classify } from './lib/consequence.js'
import { trivialTurn } from './lib/trivial_turn.js'
import { measureCall, rebuildDebit } from './lib/measured_cost.js'
import { newAgentRunsClient, markAgentRunsPrivate } from './lib/agent_runs.js'
import { restoreAgentRun, saveAgentRun } from './lib/agent_run_store.js'
import { newCostAsk } from './lib/cost_ask.js'
import { readTranscriptUsage } from './lib/transcript_usage.js'
import { routeFetch } from './lib/route_transport.js'
import { applyDataFeaturesPreference } from './lib/iq_client.js'
import * as Wire from './lib/iq_client.js'
import { registerUi, uiReset, uiTurnDone, uiEnd } from './ui_handlers.js'
import { buildRouteBody, estimateRequest, consumeRouteReset, usageRequest, parseRoutingPlan, isFreePlan, routingUsage, classifyResponse, safeErr, deadlineFrom, BACKOFF_MS, destinationFrom, effortSettings, userOrigin, displayText } from './lib/iq_client.js'
import { readKey, validKey, trafficOff, readUsageReporting, readDeviceSettings, homeFrom, pathIn, credentialAccess, LOGGED_OUT_KEY, trustedSettingsHome, processTrusted, writeTrustedSettings, persistPlanRestriction, HELPER_PROCESS_ENV } from './lib/traffic.js'
import { readAuthStatus } from './lib/auth_process.js'
import { BROWSER_LOGIN_ENABLED, KEEP_ROUTING_ON_ENABLED, TASK_FACTS_ENABLED, AGENT_RUNS_COST_ASK_ENABLED } from './lib/release_flags.js'
import { registerAuth, authReset, authEnd, authOff, authCancel } from './auth_handlers.js'
import { guessEffort, sameModel, sameChoice, canonicalModel, effortFacts, explicitModel, applicableChoice, applyChoice, effortLabel, EFFORTS, validateAnswer } from './lib/models.js'
import {
  noteRoutingUsage,
  RT_DIR,
  RT_VERSION,
  MAX_IQ_FAILS,
  TEXT,
  newRouter,
  newRecord,
  carryPick,
  carryBelowTask,
  actRow,
  carryReason,
  sessionIdentity,
  sessionHandoffPick,
  fingerprintKey,
  noteRoutingReply,
  carryEligible,
  rememberSpawnPick,
  settleCarried,
  settleUserChoice,
  statusOf,
  forgetRecord,
  planSubmit,
  fastSubmit,
  installRouteHold,
  clearRouteHold,
  settleKept,
  decide,
  belowNamed,
  historyUnavailable,
  keepNamed,
  rememberTyped,
  settleDecision,
  settleNone,
  settlePause,
  settleRefused,
  noteMainStep,
  noteCompaction,
  noteRecStep,
  replaceRecMeasurements, recSaving,
  noteTurnDone,
  savedCacheStart,
  cacheStartText,
  CACHE_START_FILE,
  decisionRow,
  lineFor,
  statusLines,
  onLine,
  planPauseText,
  routingState,
  cacheTtlMs,
  onSubscription,
  ttlIsKnown,
  routeCacheTtlSeconds,
  routeContextFacts,
  routeCacheAgeSeconds,
  writeTtlMs,
} from './lib/router.js'
import { registerRoute, cancelRouteWork } from './route_handlers.js'
import { measureTaskBudget } from './route_handlers.js'
import { newSettingsClient } from './lib/session_defaults.js'
import { newFastMode, observeFastMode, resolveFastSettings, FAST_NOTE } from './lib/fast_mode.js'

const PANE = 'iq'
const OUTCOME_FLUSH_MS = 600

async function userHome($) {
  return homeFrom(await safe($.env.get('USERPROFILE')), await safe($.env.get('HOME')))
}


function iqAccess($) {
  return {
    configured: () => pluginKey(),
    home: async () => homeFrom(await $.env.get('USERPROFILE'), await $.env.get('HOME')),
    exists: (path) => $.fs.exists(path),
    stat: (path) => $.fs.stat(path),
    read: (path) => $.fs.read(path),
    user: () => $.settings.read({ source: 'user' }),
    readSettings: (source) => $.settings.read({ source }),
    run: (argv, init) => $.process.run(argv, init),
    write: (path, text) => $.fs.write(path, text),
    nonessential: () => $.env.get('CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC'),
    disabled: () => $.env.get('IQ_ROUTER_DISABLED'),
    blocked: () => State.getSetting('authBlocked') === true,
  }
}

function fastAccess($) {
  return {
    readSettings: (source) => $.settings.read({ source }),
    disabled: () => $.env.get('CLAUDE_CODE_DISABLE_FAST_MODE'),
    readMainModel: () => $.session.model(),
    run: (argv, options) => $.process.run(argv, options),
    note: (text) => say($, text),
  }
}

const serverMode = () => FORCE_SERVER

let T = newTracker()
let M = newMeter()
let R = newRouter()
let RM = newRuntime()

function newMeter() {
  return {
    ready: false,
    off: null,
    tableHash: null,
    pricer: null,
    root: null,
    home: null,
    sessionId: null,
    startedMs: 0,
    nowMs: 0,
    errors: 0,
    quiet: false,
    sent: null,
    usage: { rateLimits: [], contextTokens: undefined },
    lastPlan: '',
    read: { state: 'idle', data: null, note: '' },
    tab: 'routing',
    series: [],
    readEpoch: 0,
    epoch: 0,
    boot: 'idle',
    bootAsOf: 0,
    costTranscriptPath: null,
    costTranscriptFiles: new Map(),
    lastMainReply: null,
    costReadChain: Promise.resolve(),
    effortTried: false,
    interactive: false,
    endReason: null,
    provisionalKnown: false,
    chain: Promise.resolve(),
    errChain: Promise.resolve(),
    errQueue: [],
  }
}

function newRuntime() {
  return {
    fastMode: null,
    ready: false,
    pricer: null,
    root: null,
    home: null,
    cwd: null,
    nowMs: 0,
    explicitEffort: null,
    explicitModel: null,
    modelEpoch: 0,
    effortEpoch: 0,
    carryEffort: null,
    requestEpoch: 0,
    planProbe: null,
    outcomes: null,
    noticeSeen: null,
    typedPrompts: [],
    taskWork: null, taskEdits: new Set(), task: null, taskEpoch: 0, taskUndos: 0, loadedSid: null, seedJob: null, resumeFacts: null, permissionMode: null,
    taskTurns: new Map(), bound: null, restoredProvenance: null, prompts: 0, downgradeAt: null, lighterPick: null,
    previousPrompt: null, lastTaskMs: 0,
    unseenHistory: false,
    pending: null,
    byTurn: new Map(),
    turnSteps: new Map(),
    chain: Promise.resolve(),
    errChain: Promise.resolve(),
    errQueue: [],
    day: '',
    part: 0,
    ttl: { force5m: false, envTtl: '', settingTtl: '', enable1h: false },
  }
}


let pluginKey = () => undefined
let SD = null



function rtNoteKey(fingerprint) {
  try {
    const tag = typeof State.keyTagOf === 'function' ? State.keyTagOf(fingerprint) : null
    if (typeof State.setKeyTag === 'function') State.setKeyTag(tag)
    return tag
  } catch (_) { return null }
}

function startSessionDefaults($) {
  if (SD) SD.client.end()
  State.startSettingsSession()
  const record = { sid: M.sessionId, client: null }
  record.client = newSettingsClient({ now: () => M.nowMs, later: (ms, fn) => $.clock.after(ms, fn),
    fetch: async (url, init) => {
      if (SD !== record || M.sessionId !== record.sid || await trafficOff(iqAccess($)) || SD !== record || M.sessionId !== record.sid) return null
      return $.http.fetch(url, init)
    },
    onResult: (value, tag) => { if (SD === record && M.sessionId === record.sid) State.stageDashboardDefaults(value, tag) },
  })
  SD = record
  scheduleSessionDefaults($)
}

function scheduleSessionDefaults($) {
  const record = SD
  if (!record) return
  $.clock.after(0, () => {
    void (async () => {
      if (SD !== record || record.sid !== M.sessionId || await trafficOff(iqAccess($))) return
      const key = await readKey(iqAccess($))
      if (!key) return
      const tag = rtNoteKey(await fingerprintKey(key))
      const destination = destinationFrom(await safe($.settings.read({ source: 'user' })))

      if (SD === record && record.sid === M.sessionId && record.tag !== tag) { record.tag = tag; record.client.reset() }
      if (SD === record && record.sid === M.sessionId) record.client.request({ ...destination, key, tag })
    })().catch(() => {})
  })
}

function prepareSessionDefaults($) {
  if (!SD || SD.sid !== M.sessionId) startSessionDefaults($)
  State.applyDashboardDefaults()
  scheduleSessionDefaults($)
}

let usageReport = null
let usageSession = newUsageSession()
let usageIdentity = null
let usageNoUsagePause = false
let usageHelpers = new Map()
let limitState = newLimitState()
let limitAuthKind
let limitObservationVersion = 0
let limitRefreshSequence = 0
let limitAppliedRefresh = 0

function limitSettings() {
  return Object.fromEntries(['planType', 'planTier', 'allowFable', 'fableBilling'].map((key) => [key, State.getSetting(key)]))
}
function savingsBilling(facts) {
  if (!facts) return undefined
  const model = R.named?.model || M.sent?.model
  const billingMode = turnBillingMode(facts, model)
  return { billingMode, creditBilledFamily: billingMode === 'extra_usage' && facts.credit_billed_families.includes(modelFamily(model)) ? 'fable' : null }
}
function currentLimits(nowMs = Math.max(M.nowMs, RM.nowMs)) {
  if (!LIMIT_AWARE_ENABLED) return null
  const facts = limitState.configure(limitSettings(), nowMs)
  R.limitFacts = facts
  R.noUsage = limitState.blocked(nowMs)
  if (!R.noUsage && R.pause?.kind === 'no_usage') { R.pause = null; R.pauseNoted = false }
  return { ...facts, blocked: R.noUsage, authKind: limitAuthKind }
}

function saveLimits(nowMs) {
  if (!LIMIT_AWARE_ENABLED) return
  currentLimits(nowMs)
  State.setLimitReading(limitState.saved(nowMs))
}

async function refreshLimits($) {
  if (!LIMIT_AWARE_ENABLED) return null
  return refreshLimitFacts({
    authorize: () => $.session.authorize(),
    authStatus: () => readAuthStatus(iqAccess($)),
    apiKeyPresent: async () => {
      const value = await $.env.get('ANTHROPIC_API_KEY')
      return typeof value === 'string' && value.trim() !== ''
    },
    usage: () => $.session.usage(), now: () => $.clock.now(),
  })
}

async function refreshLimitFacts(access) {
  if (!LIMIT_AWARE_ENABLED) return null
  const state = limitState
  const version = limitObservationVersion
  const sequence = ++limitRefreshSequence
  const auth = await readLimitAuth(access)
  const observed = await safe(access.usage())
  const nowMs = await access.now()

  if (state !== limitState || version !== limitObservationVersion || sequence < limitAppliedRefresh) return currentLimits(nowMs)
  limitAppliedRefresh = sequence
  limitAuthKind = auth.kind
  limitState.configure(limitSettings(), nowMs)
  limitState.auth(auth.kind, auth.apiKeyPresent, nowMs)
  if (Array.isArray(observed?.rateLimits)) limitState.reading(observed.rateLimits, nowMs)
  saveLimits(nowMs)
  if (SAVINGS_MODES_ENABLED || USAGE_REPORTS_ENABLED) usageSession.reading(M.usage.rateLimits, nowMs, State.getSetting('planType'), savingsBilling(currentLimits(nowMs)))
  return currentLimits(nowMs)
}

function noUsage(nowMs) { return LIMIT_AWARE_ENABLED && currentLimits(nowMs).blocked }
function noteNoUsage(nowMs) {
  if (!LIMIT_AWARE_ENABLED) return
  limitObservationVersion += 1
  limitState.refused(nowMs)
  usageSession.invalidateReporting()
  saveLimits(nowMs)
}

async function flushLimitSettings($) {
  if (!LIMIT_AWARE_ENABLED) return
  const text = State.takePendingSettings()
  if (text !== null) await safe(writeTrustedSettings(iqAccess($), text))
}

function skippedNoUsage(nowMs) {
  if (!LIMIT_AWARE_ENABLED) return false
  const notice = limitState.notice(nowMs)

  const facts = currentLimits(nowMs)
  usageSession.skipNoUsage({ at: nowMs, billingMode: facts.billing_mode, familiesExhaustedCount: facts.exhausted_families.length,
    reportEligible: USAGE_REPORTS_ENABLED && State.getSetting('usageReporting') === 'on' && State.getSetting('authBlocked') !== true && !!usageIdentity?.paid,
    setting: State.getSetting('planType') })
  return notice
}

function usageEntitlement(key, paid) {
  if (usageIdentity && usageIdentity.key !== key) usageSession.invalidateReporting()
  usageIdentity = { key, paid }
  if (!paid) usageSession.invalidateReporting()
  else if (usageReport) void usageReport.refresh()
}

async function usageEligibility($) {
  usageSession.expire(Math.max(M.nowMs, Date.now()))


  if (!USAGE_REPORTS_ENABLED || typeof State.dailyTotalsAllowed !== 'function' || !State.dailyTotalsAllowed()) return { eligible: false }
  const key = await readKey(iqAccess($))
  const killed = await trafficOff(iqAccess($))
  const { base, dev } = destinationFrom(await safe($.settings.read({ source: 'user' })))
  return { eligible: RM.ready && !killed && !R.killed && !(R.pause && R.pause.kind === 'auth') &&
    !usageNoUsagePause && !noUsage(Math.max(M.nowMs, Date.now())) && State.getSetting('authBlocked') !== true && State.getSetting('usageReporting') === 'on' &&
    typeof key === 'string' && !!key && !!base,
    key, base, dev, context: typeof key === 'string' ? key + '|' + (RM.cwd || '') : '' }
}

function usageStart($) {
  if (usageReport) usageReport.dispose()
  usageIdentity = null
  usageHelpers = new Map()
  usageNoUsagePause = false
  usageReport = USAGE_REPORTS_ENABLED ? newUsageReportClient({ now: () => Math.max(M.nowMs, Date.now()),
    later: (ms, fn) => $.clock.after(ms, fn), fetch: (url, init) => noUsage(Math.max(M.nowMs, Date.now())) ? null : $.http.fetch(url, init), eligibility: () => usageEligibility($), clientVersion: VERSION }) : null
  usageSession = newUsageSession(usageReport)
  usageSession.reading(M.usage.rateLimits, M.nowMs, State.getSetting('planType'), savingsBilling(currentLimits(M.nowMs)))
}

async function usageStep($, e, result, begun, pricing) {
  if (!SAVINGS_MODES_ENABLED && !USAGE_REPORTS_ENABLED || !result) return
  const at = await $.clock.now()
  const u = result.usage && typeof result.usage === 'object' ? result.usage : null
  const model = u && u.model || e.model
  const row = begun.measured
  const price = row ? { usd: row.paid_usd, priced: row.paid_usd !== null } : null
  const helper = e.agentId && usageHelpers.get(e.agentId)
  let helperDecision = 'none'
  let helperEligible = false
  if (helper) {
    helperDecision = helper.routed ? 'routed' : helper.kept ? 'kept' : 'none'
    helperEligible = helper.routed || !!(helper.prev && helper.prev.routed)
  }
  if (helper && u && RM.pricer) {
    pricing = row ? { actualUsd: row.paid_usd, namedUsd: row.saved_usd === null ? null : row.paid_usd + row.saved_usd } : null
    helper.prev = { ctx: row ? row.usage.input + row.usage.cache_read + row.usage.cache_write_5m + row.usage.cache_write_1h : 0, startMs: begun.startMs, endMs: at, routed: helper.routed }

  }
  if (row?.savings_excluded) helperEligible = false
  if (!u) { usageNoUsagePause = true; usageSession.invalidateReporting() }
  else usageNoUsagePause = false
  const session = usageSession
  const gate = USAGE_REPORTS_ENABLED ? await usageEligibility($) : { eligible: false }
  if (session !== usageSession) return

  if (gate.eligible && typeof rtNoticeProactive === 'function') await rtNoticeProactive($)
  const facts = currentLimits(at)
  const completionMode = facts?.billing_mode
  const billingMode = begun.billingMode === 'subscription' && completionMode === 'extra_usage' ? 'extra_usage' : begun.billingMode ?? turnBillingMode(facts, model)
  const billing = LIMIT_AWARE_ENABLED ? { billingMode, creditBilledFamily: begun.creditBilledFamily, familiesExhaustedCount: facts.exhausted_families.length } : {}
  session.stage({ rec: e.agentId ? null : begun.rec, changed: begun.changed === true, model, usage: u, price, pricing,
    ...billing,
    at, reportEligible: gate.eligible, rateLimits: M.usage.rateLimits, setting: State.getSetting('planType'), helperDecision, helperEligible })
}
let credentials = null
let sessionOff = false
let sessionGeneration = 0
let routingIntent = 0

export function register(on, options = {}) {
  let lastPlanType = State.getSetting('planType')
  let lastReporting = State.getSetting('usageReporting')
  let lastAuthBlocked = State.getSetting('authBlocked')
  State.subscribe(() => {
    const privateUsage = State.getSetting('sessionEstimates') !== true || State.getSetting('usageReporting') !== 'on'
    if (T.measured && privateUsage !== (T.agentRunsConsentOff === true)) { markAgentRunsPrivate(T, getCostCalls(T)); T.agentRunsConsentOff = privateUsage }
    if (!AGENT_RUNS_COST_ASK_ENABLED || State.getSetting('sessionEstimates') !== true || State.getSetting('usageReporting') !== 'on') T.costAsk?.close()
    const plan = State.getSetting('planType')
    const reporting = State.getSetting('usageReporting')
    const authBlocked = State.getSetting('authBlocked')
    if (plan !== lastPlanType) clearRouteHold(R)
    if (plan !== lastPlanType) usageSession.reading(M.usage.rateLimits, M.nowMs, plan)
    if (reporting !== lastReporting || authBlocked !== lastAuthBlocked) {
      usageSession.invalidateReporting()
      if (usageReport && reporting === 'on' && authBlocked !== true) void usageReport.refresh()
    }
    lastPlanType = plan; lastReporting = reporting; lastAuthBlocked = authBlocked
    currentLimits(Math.max(M.nowMs, RM.nowMs))
  })
  const configuredKey = options.iq_api_key
  credentials = credentialAccess(configuredKey)
  pluginKey = () => State.getSetting('authBlocked') === true ? LOGGED_OUT_KEY : credentials.read()

  registerRoute(on, { getR: () => R, getRM: () => RM, getM: () => M, getT: () => T, pluginKey,
    limitState: currentLimits, refreshLimits: refreshLimitFacts, noUsage, noteNoUsage, fastMode: rtFastMode,
    noteUsageEntitlement: (key, paid) => usageEntitlement(key, paid),
    writeSubagentDecision: (row, access) => rtAppendRows(access, [row], Date.parse(row.ts)),
    noteHelperPlan: (id, plan) => { if (SAVINGS_MODES_ENABLED || USAGE_REPORTS_ENABLED) { usageHelpers.set(id, { ...plan, prev: null }); if (usageHelpers.size > 128) usageHelpers.delete(usageHelpers.keys().next().value) } },
  })




  on('session.start', async ($, e, next) => {
    const previous = { router: R, runtime: RM, armed: R.armed }
    if (LIMIT_AWARE_ENABLED) limitObservationVersion += 1
    R.armed = false
    RM.requestEpoch += 1
    sessionGeneration += 1
    sessionOff = false
    authReset()
    await State.settingsSettled()
    if (typeof T !== 'undefined') T.agentRunsClient = null
    State.loadSettings(null)
    try {
      await startMeter($, e)
    } catch (err) {
      countError($, 'session.start', err)
    }
    try {
      await rtStart($, e, previous)
    } catch (err) {
      await rtNoteError($, 'session.start', err)
    }
    uiReset()
    try { startSessionDefaults($) } catch (_) {}
    const result = await next(e)
    await flushLimitSettings($)
    try {
      await writeStatus($, e)
    } catch (err) {
      countError($, 'session.start', err)
    }
    await flushErrors($)
    return result
  })

  on('classic.SessionStart', async ($, e, next) => {
    const result = await next(e)
    try {
      if (typeof e.transcript_path === 'string') M.costTranscriptPath = e.transcript_path
      RM.permissionMode = typeof e.permission_mode === 'string' ? e.permission_mode : RM.permissionMode
      if (e.source === 'resume' || e.source === 'fork') {
        RM.unseenHistory = true
        RM.resumeFacts = { context_tokens: Number.isSafeInteger(e.context_tokens) && e.context_tokens >= 0 ? e.context_tokens : null,
          seconds_since_last_response: Number.isFinite(e.seconds_since_last_response) ? e.seconds_since_last_response : null,
          prompt_cache_likely_expired: e.prompt_cache_likely_expired === true }
        rtCrossCheckCache(R, RM, await $.clock.now())
        if (!RM.taskEvidence && !RM.seedJob) await rtRestoreTask($, RM.loadedSid)
      }
    } catch (_) {}
    return result
  })




  on('prompt.submit', async ($, e, next) => {
    if (isHumanKind(e.origin?.kind)) T.costAsk?.humanPrompt()
    await safe(ensureInteractive($))
    if (LIMIT_AWARE_ENABLED) await safe(refreshLimits($))
    let sub = null
    if (M.ready && !M.quiet) {
      try {
        sub = await onSubmit($, e)
      } catch (err) {
        countError($, 'prompt.submit', err)
      }
    }
    let rsub = null
    try { prepareSessionDefaults($) } catch (_) {}
    try {
      rsub = await rtSubmit($, e)
    } catch (err) {
      await rtNoteError($, 'prompt.submit', err)
    }
    let result
    try { result = await next(e) } catch (err) { if (rsub !== null) rtDropped(rsub); throw err }
    if (rsub !== null && result && result.drop !== undefined) {
      try {
        rtDropped(rsub)
      } catch (err) {
        await rtNoteError($, 'prompt.submit', err)
      }
    }
    else if (rsub && rsub.start) rsub.start()
    else if (rsub && rsub.acceptTask) rsub.acceptTask()
    else if (rsub === null && !(result && result.drop !== undefined)) {
      try { rtTypedOverTurn(e) } catch (_) {}
    }
    if (sub !== null) {
      try {
        if (result && result.drop !== undefined) dropPending(sub.tracker, sub.pend)
        else if (!M.quiet) {
          const line = await onSubmitLate($, e, sub)
          if (line) say($, line)
        }
      } catch (err) {
        countError($, 'prompt.submit', err)
      }
    }
    await flushErrors($)
    await flushLimitSettings($)
    return result
  }).catch(($, e, next) => next(e))

  on('agent.spawn', { subagentType: /./ }, async ($, e, next) => {
    const router = R
    const activePick = R.lastAppliedPick
    let pick = null
    try { if (rtLive() && statusOf(R, await $.clock.now()) === 'on') pick = activePick } catch (_) {}
    const result = await next(e)
    try { if (router === R && !result?.deny) { rememberSpawnPick(R, pick, e, result); rtTaskSpawn(e) } } catch (_) {}
    return result
  })


  on('agent.spawn', { subagentType: /./ }, async ($, e, next) => {
    let home = null
    try { home = { tracker: T, router: R, seg: T.cur, rec: R.current } } catch (_) {}
    const result = await next(e)
    try {
      if (home && home.tracker === T && home.router === R && result?.agentId && !result.deny) {
        bindCostSource(T, result.agentId, { seg: home.seg, rec: home.rec })
      }
    } catch (_) {}
    return result
  })

  on('turn.start', async ($, e, next) => {
    if (M.ready && !M.quiet) {
      try {
        M.nowMs = await $.clock.now()
        onTurnStart(T, { nowMs: M.nowMs })
        $.ui.invalidate('ui.render')
      } catch (err) {
        countError($, 'turn.start', err)
      }
    }
    try {
      rtTurnStart(e)
    } catch (err) {
      await rtNoteError($, 'turn.start', err)
    }
    const result = await next(e)
    await flushErrors($)
    return result
  })




  on('turn.step', async function* ($, e, next) {

    await T.costAsk?.waitAt((ms, fn) => $.clock.after(ms, fn))
    const earlyDenial = T.costAsk?.stepDenial(e.agentId, false)
    if (earlyDenial) return { deny: earlyDenial }
    const router = R, runtime = RM
    const book = { tracker: T, meter: { ...M }, router, runtime, helpers: usageHelpers }
    let begun = { e2: e, startMs: null, rec: null, namedOriginal: { model: e.model, effort: e.effort } }
    try {
      begun = await rtStepBegin($, e)
    } catch (err) {
      await rtNoteError($, 'turn.step', err)
    }
    let key = null
    if (book.meter.ready && !book.meter.quiet) {
      try {
        key = await stepBegin($, begun.e2, book)
      } catch (err) {
        countError($, 'turn.step', err)
      }
    }

    if (await rtFastMode(fastAccess($))) {
      if (begun.rec) settleKept(router, begun.rec, 'fast_mode')
      begun.e2 = e
      begun.fastMode = true
      begun.changed = false
      if (key !== null) noteStepStart(begun.e2, key, book.meter.nowMs, book)
    }

    await book.tracker.costAsk?.waitAt((ms, fn) => $.clock.after(ms, fn))

    if (begun.e2 !== e) {
      const nowMs = key !== null ? book.meter.nowMs : runtime.nowMs
      const sameSession = R === router && RM === runtime
      const reason = begun.rec?.carry ? carryReason(router, begun.rec.carry, nowMs, begun.carryFingerprint) : null
      if (!sameSession || reason || router.routingRefused || !rtLive() || statusOf(router, nowMs) !== 'on') {
        if (begun.rec && (begun.rec.sentSteps || begun.rec.steps) === 0) {
          begun.rec.named = { ...begun.namedOriginal }
          settleKept(router, begun.rec, reason || 'routing_unavailable')
        }
        begun.e2 = e
        begun.changed = false
        if (key !== null) noteStepStart(e, key, nowMs, book)
      }
    }
    const denial = book.tracker.costAsk?.stepDenial(e.agentId)
    if (denial) return { deny: denial }
    if (book.tracker.costAsk?.toolDenial()) begun.e2 = { ...begun.e2, tools: [] }
    if (begun.rec && R === router && RM === runtime) begun.rec.sentSteps = (begun.rec.sentSteps || 0) + 1
    let result
    if (begun.e2 === e) {
      result = yield* next(begun.e2)
    } else {
      let started = false
      let finished = false
      let stream = null
      try {
        stream = next(begun.e2)
        let s = await stream.next()
        while (s.done !== true) {
          started = true
          yield s.value
          s = await stream.next()
        }
        result = s.value
        finished = true
      } catch (err) {
        finished = true
        if (started) throw err
        await rtNoteError($, 'turn.step.rewrite', err)
        if (begun.rec !== null) settleRefused(router, begun.rec)
        begun = { e2: e, startMs: begun.startMs, rec: begun.rec, namedOriginal: { model: e.model, effort: e.effort } }
        if (begun.rec && R === router && RM === runtime) begun.rec.sentSteps = (begun.rec.sentSteps || 0) + 1
        await book.tracker.costAsk?.waitAt((ms, fn) => $.clock.after(ms, fn))
        const retryDenial = book.tracker.costAsk?.stepDenial(e.agentId)
        if (retryDenial) return { deny: retryDenial }
        result = yield* next(e)
      } finally {
        if (!finished && stream !== null) {
          try {
            await stream.return(undefined)
          } catch (_) {

          }
        }
      }
    }
    if (key !== null && !book.meter.quiet) {
      try {
        await stepEnd($, begun.e2, key, result, begun, book)
        if (book.tracker.agentRun && !e.agentId && book.tracker === T && book.meter.sessionId === M.sessionId) agentRunsStop($, true)
      } catch (err) {
        countError($, 'turn.step', err)
      }
    }
    if (R !== router || RM !== runtime) return result
    try { await rtTaskStep($, e, result, begun) } catch (_) {}
    try {
      const pricing = await rtStepEnd($, begun.e2, result, begun)
      if (LIMIT_AWARE_ENABLED) {
        const nowMs = await $.clock.now()
        limitObservationVersion += 1
        limitState.step({ model: begun.e2.model, result, nowMs, agentId: e.agentId, startedAtMs: begun.startMs, exhaustedAtStart: begun.limitAllExhausted })
        saveLimits(nowMs)
      }
      await usageStep($, begun.e2, result, begun, pricing)
      await flushLimitSettings($)
    } catch (err) {
      await rtNoteError($, 'turn.step', err)
    }
    await flushErrors($)
    return result
  })

  on('tool.call', async ($, e, next) => {
    const denial = T.costAsk?.toolDenial()
    if (denial) return { deny: denial }
    return next(e)
  })

  on('turn.complete', async ($, e, next) => {
    await safe(ensureInteractive($))
    let line = null
    if (M.ready && !M.quiet) {
      try {
        line = await onComplete($, e)
      } catch (err) {
        countError($, 'turn.complete', err)
      }
    }
    const result = await next(e)
    try {
      if (!e.agentId) await syncCostTranscript($, M.costTranscriptPath)
      await rtComplete($, e)
    } catch (err) {
      await rtNoteError($, 'turn.complete', err)
    }
    if (e.agentId) { try { agentRunsStop($) } catch (_) {} }
    uiTurnDone()
    if (M.ready && !M.quiet) {
      try {
        await flushRows($, M.nowMs)
      } catch (err) {
        countError($, 'turn.complete', err)
      }
    }
    await flushErrors($)
    if (line === null || !M.interactive) return result

    const inner = result && typeof result.text === 'string' && result.text !== e.answer && result.text !== '' ? result.text + '\n' : ''
    return { ...result, text: inner + line }
  })

  on('classic.Stop', async ($, e, next) => {
    const result = await next(e)
    await syncCostTranscript($, e.transcript_path || M.costTranscriptPath)
    try { agentRunsStop($) } catch (_) {}
    return result
  })
  on('classic.SubagentStop', async ($, e, next) => {
    const result = await next(e)
    if (e.agent_id) {
      await syncCostTranscript($, e.agent_transcript_path, e.agent_id)
      const helper = T.helpers?.get(e.agent_id) || {}
      helper.done = true
      helper.outcome = e.isAborted ? 'cancelled' : e.isError ? 'failed' : 'success'
      T.helpers?.set(e.agent_id, helper)
      try { agentRunsStop($) } catch (_) {}
    }
    return result
  })



  on('session.compact', { trigger: ['manual', 'auto', 'plugin'] }, async ($, e, next) => {
    const result = await next(e)
    try {
      if (!e.agentId && result && !result.skip) {
        noteCompaction(R)
        $.ui.invalidate('ui.render')
      }
    } catch (err) {
      await rtNoteError($, 'session.compact', err, { count: false })
    }
    return result
  })



  on('session.compact', { trigger: ['manual', 'auto', 'plugin'] }, async ($, e, next) => {
    if (!e.agentId) clearRouteHold(R)
    return next(e)
  })

  on('session.attach', async ($, e, next) => {
    const result = await next(e)
    try {
      if (!M.interactive) {
        M.interactive = true
        await rtAutoArm($)
        $.ui.invalidate('ui.render')
        await writeStatus($, e)
      }
    } catch (err) {
      countError($, 'session.attach', err)
    }
    await flushErrors($)
    return result
  })

  on('session.measure', async ($, e, next) => {
    const result = await next(e)
    if (LIMIT_AWARE_ENABLED) {
      try {
        const nowMs = await $.clock.now()
        clearRouteHold(R)
        limitObservationVersion += 1
        limitState.reading(e.rateLimits, nowMs, { fresh: Array.isArray(e.changed) && e.changed.includes('rateLimits') })
        saveLimits(nowMs)
        await flushLimitSettings($)
      } catch (_) {}
    }
    if (M.ready && !M.quiet) {
      try {
        await onMeasure($, e)
        if (measureTaskBudget()) $.ui.invalidate('ui.render')
      } catch (err) {
        countError($, 'session.measure', err)
      }
    }
    await flushErrors($)
    return result
  })


  on('session.end', async ($, e, next) => {
    T.costAsk?.close()
    try { agentRunsFinish($) } catch (_) {}
    const routingWasOn = R.armed
    sessionGeneration += 1
    authEnd()

    R.armed = false
    RM.requestEpoch += 1


    let outcomeFlush = null
    try { if (typeof rtOutcomeFlushStart === 'function') outcomeFlush = rtOutcomeFlushStart($, e) } catch (_) {}
    if (SD) SD.client.end()
    SD = null
    if (LIMIT_AWARE_ENABLED && e.reason === 'logout') { limitObservationVersion += 1; limitState.logout(); limitAuthKind = null; saveLimits(await $.clock.now()); usageSession.invalidateReporting() }
    await flushLimitSettings($)
    usageSession.end()
    if (usageReport) void usageReport.end()
    if (M.ready && !M.quiet) {
      try {
        await onEnd($, e)
      } catch (err) {
        countError($, 'session.end', err)
      }
    }
    try {
      await rtEnd($, e, routingWasOn)
    } catch (err) {
      await rtNoteError($, 'session.end', err)
    }
    uiEnd()
    await flushErrors($)
    if (outcomeFlush) { try { await outcomeFlush } catch (_) {} }
    return next(e)
  })



  on('command.run', { command: 'cost-read' }, async ($, e, next) => {
    try {
      return await onCostRead($, e)
    } catch (err) {
      countError($, 'command.run', err)
      say($, 'cost-read hit an internal error (see ~/.claude/iq/meter/errors.log).')
      await flushErrors($)
      return {}
    }
  })

  on('command.run', { command: 'iq-route' }, async ($, e, next) => {
    try {
      return await rtCommand($, e)
    } catch (err) {
      await rtNoteError($, 'command.run', err)
      await flushErrors($)
      return { text: 'iq-route hit an internal error (see ~/.claude/iq/router/errors.log).' }
    }
  })

  on('command.run', { command: 'effort' }, async ($, e, next) => {
    const result = await next(e)
    if (userOrigin(e) && !result?.deny) {
      const value = String(e.args ?? '').trim().toLowerCase()
      if (EFFORTS.includes(value) || value === 'auto' || value === 'default') {
        RM.effortEpoch = (RM.effortEpoch || 0) + 1
        RM.carryEffort = EFFORTS.includes(value) ? value : null
      }
      if (EFFORTS.includes(value)) { try { rtUndoRaise('effort', value) } catch (_) {}; RM.explicitEffort = value }
      else if (value === 'auto' || value === 'default') RM.explicitEffort = null
    }
    return result
  })

  on('command.run', { command: 'model' }, async ($, e, next) => {
    const result = await next(e)


    return result
  })

  on('classic.PostModelSwitch', async ($, e, next) => {
    const result = await next(e)
    if (typeof e.to_model === 'string' && e.to_model !== '') {
      const explicit = ['picker', 'command', 'sdk'].includes(e.source) &&
        e.requested_model != null && !['default', 'auto'].includes(String(e.requested_model).trim().toLowerCase())
      if (explicit) { try { rtUndoRaise('model', e.to_model) } catch (_) {} }
      RM.explicitModel = explicit ? e.to_model : null
      RM.modelEpoch = (RM.modelEpoch || 0) + 1
      if (['picker', 'command', 'sdk'].includes(e.source)) {
        RM.explicitEffort = null
        RM.effortEpoch = (RM.effortEpoch || 0) + 1
        RM.carryEffort = null
      }
    }
    return result
  })

  on('command.run', { command: 'clear' }, async ($, e, next) => {
    const result = await next(e)
    if (userOrigin(e) && !result?.deny) RM.explicitEffort = null
    return result
  })

  if (BROWSER_LOGIN_ENABLED === true && KEEP_ROUTING_ON_ENABLED === true) registerAuth(on, {
    enabled: () => BROWSER_LOGIN_ENABLED === true && KEEP_ROUTING_ON_ENABLED === true,
    interactive: () => M.interactive,
    ready: () => M.ready && RM.ready,
    directoryAllowed: (cwd, home) => {
      if (typeof cwd !== 'string' || typeof home !== 'string') return false
      return true
    },
    pluginKey,
    begin: () => { routingIntent += 1; sessionOff = false },
    stopRouting: () => { rtDisarm(); cancelRouteWork() },
    disarm: () => {
      routingIntent += 1
      credentials.deny()
      usageIdentity = null
      if (LIMIT_AWARE_ENABLED) { limitObservationVersion += 1; limitState.logout(); limitAuthKind = null; saveLimits(Math.max(M.nowMs, RM.nowMs)) }
      rtDisarm()
      cancelRouteWork()
    },
    installKey: (key, stillCurrent) => !sessionOff && stillCurrent() && credentials.activate(key),
    activate: async (key, stillCurrent, access) => {
      const generation = sessionGeneration
      const live = () => generation === sessionGeneration && !sessionOff && stillCurrent()
      if (!live() || !credentials.activate(key)) return false
      try {
        const armed = await rtArm(access, live)
        if (!armed && live()) { rtDisarm(); cancelRouteWork() }
        return armed
      } catch (_) { if (live()) { rtDisarm(); cancelRouteWork() } return false }
    },
  })


  registerUi(on, {
    pluginKey,
    limitState: currentLimits, refreshLimits: refreshLimitFacts,
    ready: () => M.ready && !M.quiet,
    interactive: () => M.interactive,
    markInteractive: () => (M.interactive = true),
    meter: (isWorking) => measuredMeter(isWorking),
    routing: () => currentRouting(),
    bandRouting: () => bandRouting(),
    router: () => R,
    pricer: () => RM.pricer || M.pricer,
    usage: () => M.usage,
    working: () => T.turnOpen === true,
    sent: () => M.sent,
    sessionId: () => M.sessionId,
    usageState: (nowMs = M.nowMs) => ({ ...usageSession.view(State.getSetting('planType'), nowMs), free: !!usageIdentity && !usageIdentity.paid,
      reportingActive: USAGE_REPORTS_ENABLED && RM.ready && State.getSetting('authBlocked') !== true && State.getSetting('usageReporting') === 'on' && !!usageIdentity && usageIdentity.paid && R.armed && !R.killed && !R.pause && !R.stopped && !R.errorsOff && !usageNoUsagePause && !noUsage(nowMs) }),
    paidForKey: (key) => !!usageIdentity && usageIdentity.paid && usageIdentity.key === key,
    read: () => M.read,
    tab: { get: () => M.tab, set: (t) => (M.tab = t) },
    keepRoutingEnabled: () => KEEP_ROUTING_ON_ENABLED === true,
    notReadyText: () => NOTICE.notReady + (M.off || 'it did not start') + '.',
  })

}

function measuredMeter(isWorking) {
  const meter = sessionMeter(currentMeterView(isWorking), T)
  if (State.getSetting('sessionEstimates') === true && T.agentRun) meter.session.remaining_likely_usd = T.agentRun.remainingLikelyUsd
  return meter
}

function agentRunsFinish($) {
  const tracker = T, state = tracker.agentRun
  if (!state?.runId || !tracker.agentRunsClient || R.dirRefused || usageIdentity?.paid === false || isFreePlan(R.plan) || sessionOff ||
      State.getSetting('sessionEstimates') !== true || State.getSetting('usageReporting') !== 'on') return
  void (async () => {
    if (await trafficOff(iqAccess($))) return
    const key = await readKey(iqAccess($))
    if (!key || tracker !== T) return
    const destination = destinationFrom(await safe($.settings.read({ source: 'user' })))
    await tracker.agentRunsClient.finish({ key, ...destination })
  })().catch(() => {})
}


async function agentRunsRestore($) {
  if (!M.ready || !M.sessionId || sessionOff || R.dirRefused || usageIdentity?.paid === false || isFreePlan(R.plan) ||
      State.getSetting('sessionEstimates') !== true || State.getSetting('usageReporting') !== 'on') return
  const tracker = T, meter = M
  tracker.agentRun ||= TaskState.newAgentRunState()
  const state = tracker.agentRun
  const loading = state.loading
  if (loading) return loading
  if (await trafficOff(iqAccess($)) || tracker !== T || meter !== M || R.dirRefused || sessionOff || usageIdentity?.paid === false || isFreePlan(R.plan) ||
      State.getSetting('sessionEstimates') !== true || State.getSetting('usageReporting') !== 'on') {
    if (state.loading === loading) state.loading = null
    return
  }
  state.loading ||= restoreAgentRun(state, iqAccess($), meter.home, meter.sessionId, !!tracker.boot, tracker.boot?.usd)
  await state.loading
}

function agentRunsStop($, step = false) {
  if (State.getSetting('sessionEstimates') !== true || State.getSetting('usageReporting') !== 'on') {
    if (typeof T !== 'undefined') { T.costAsk?.close(); if (T.measured) markAgentRunsPrivate(T, getCostCalls(T)) }
    return
  }
  if (!AGENT_RUNS_COST_ASK_ENABLED) T.costAsk?.close()
  if (!M.ready || !M.sessionId || R.dirRefused || usageIdentity?.paid === false || isFreePlan(R.plan)) return
  if (step && !AGENT_RUNS_COST_ASK_ENABLED) return
  const tracker = T, meter = M
  if (!tracker.measured) return
  tracker.agentRun ||= TaskState.newAgentRunState()
  const state = tracker.agentRun
  if (state.disabled) return
  const live = () => tracker === T && meter === M && State.getSetting('sessionEstimates') === true && State.getSetting('usageReporting') === 'on' && usageIdentity?.paid !== false && !R.dirRefused && !isFreePlan(R.plan) && !sessionOff
  if (AGENT_RUNS_COST_ASK_ENABLED && (!tracker.costAsk || tracker.costAsk.closed())) {
    tracker.agentRunsClient = null
    tracker.costAsk = newCostAsk({
    enabled: () => live() && AGENT_RUNS_COST_ASK_ENABLED,
    interactive: () => meter.interactive === true,
    ask: (question, options) => $.ui.ask(question, options),
    status: text => $.ui.status(text),
    toast: text => $.ui.toast(text),
    later: (ms, fn) => $.clock.after(ms, fn),
    answer: async (id, code) => {
      if (!live() || await trafficOff(iqAccess($))) return
      const key = await readKey(iqAccess($))
      if (!key || !live()) return
      const destination = destinationFrom(await safe($.settings.read({ source: 'user' })))
      return tracker.agentRunsClient.answer(id, code, { key, ...destination })
    },
    })
    if (state.runId && !state.resumeNeeded) tracker.costAsk.start(state.limits)
  }
  if (step && !tracker.costAsk?.shouldReport(tracker.measured.paid_usd)) return
  const chars = tracker.cur?.pend?.chars || 0
  const ask = { prompt_chars: chars, prompt_tokens_est: Math.ceil(chars / 4),
    context_tokens_est: M.usage?.contextTokens, effort: M.sent?.effort }
  tracker.agentRunsClient ||= newAgentRunsClient({ state, allowed: live,
    costAsk: tracker.costAsk,
    persist: value => saveAgentRun(iqAccess($), meter.home, meter.sessionId, value),
    later: (ms, fn) => $.clock.after(ms, fn),
    fetch: async (url, init) => {
      State.refreshSessionEstimates?.(await readDeviceSettings(iqAccess($)))
      if (!live() || await trafficOff(iqAccess($)) || !live()) return { skipped: true }
      return $.http.fetch(url, init)
    },
    onChange: () => { if (live()) $.ui.invalidate('ui.render') },
  })
  void (async () => {
    if (!live() || await trafficOff(iqAccess($))) return
    const key = await readKey(iqAccess($))
    if (!key || !live()) return
    const destination = destinationFrom(await safe($.settings.read({ source: 'user' })))
    state.loading ||= restoreAgentRun(state, iqAccess($), meter.home, meter.sessionId, !!tracker.boot, tracker.boot?.usd)
    await state.loading
    if (!live()) return
    if (live()) {
      const current = tracker.measured
      const calls = []
      for (const call of getCostCalls(tracker)) {
        const rows = call.measured?.reportedCalls || (call.measured ? [call.measured] : [])
        for (let i = 0; i < rows.length; i++) {
          const ref = await sha256Hex(new TextEncoder().encode(JSON.stringify([meter.bootAsOf || meter.startedMs || null, call.source, call.key, i])))
          calls.push({ ...rows[i], private: call.agentRunsPrivate === true, agentId: call.agentId || (call.source !== 'main' ? call.source : null), usage_ref: ref })
        }
      }
      const total = (state.localBase || 0) + current.paid_usd
      if (!live() || !state.runId && !calls.length && !(total > 0)) return
      await tracker.agentRunsClient.stop({ enabled: true, calls, total, privateThrough: tracker.agentRunsPrivateThrough === undefined ? 0 : (state.localBase || 0) + tracker.agentRunsPrivateThrough, privateHelperUsd: (state.helperBase || 0) + (tracker.agentRunsPrivateHelpers || 0), ask, key, ...destination,
        onQueued: () => {
          state.observed = { paid_usd: current.paid_usd, calls: current.calls, usage: { ...current.usage } }
          tracker.costAsk?.reported(current.paid_usd)
        },
      })
    }
  })().catch(() => {})
}




async function startMeter($, e) {
  if (typeof T !== 'undefined') T.costAsk?.close()
  M = newMeter()
  T = newTracker()
  M.costTranscriptPath = typeof e?.transcript_path === 'string' ? e.transcript_path : typeof e?.transcriptPath === 'string' ? e.transcriptPath : null
  M.interactive = !!(e && e.isInteractive === true)
  if (!M.interactive) await ensureInteractive($)
  M.root = $.plugin.root
  M.startedMs = await $.clock.now()
  M.nowMs = M.startedMs
  M.home = await trustedSettingsHome(iqAccess($))

  try {
    await $.command.register({ name: 'cost-read', description: 'Cost read of this session (API-equivalent dollars)', argumentHint: '[session id]', immediate: true })
    await $.command.register({ name: 'iq', description: 'IQ routing, cost and plan at a glance', immediate: true })
  } catch (err) {
    countError($, 'session.start.command', err)
  }

  State.loadSettings(null)
  State.loadSettings(await readDeviceSettings(iqAccess($)))
  try { rtNoteKey(await fingerprintKey(await readKey(iqAccess($)))) } catch (_) { /* the stored policy then reads as unknown */ }
  let problem = null
  try {
    problem = await loadData($)
  } catch (err) {
    problem = 'missing'
    countError($, 'session.start.load', err)
  }
  if (problem !== null) {
    M.off = problem === 'changed' ? 'its cost data is not the version it was built with' : 'its cost data files could not be read'
    say($, problem === 'changed' ? NOTICE.tablesChanged : NOTICE.dataMissing)
    return
  }
  M.ready = true
  M.sessionId = (await safe($.session.id())) || null
  const usage = await safe($.session.usage())
  if (usage) takeUsage(usage)
  M.bootAsOf = M.startedMs
  const held = await safe($.session.turns())
  if (typeof held === 'number' && held > 0) T.resumed = true
  await maybeBootstrap($, false)
  if (State.getSetting('sessionEstimates') === true) void agentRunsRestore($).catch(() => {})
}


async function loadData($) {
  const c = await $.fs.read(pathIn(M.root, CARD_FILE), { as: 'bytes' })
  const cb = bytesFromBase64(c.base64)
  if ((await sha256Hex(cb)) !== PIN_CARD) return 'changed'
  M.pricer = makePricer(JSON.parse(utf8(cb)))
  if (serverMode()) return null
  return null
}





async function writeStatus($, e) {
  if (!M.home) return
  try {
    const ver = await safe($.session.version())
    const status = {
      name: NAME,
      version: VERSION,
      started: isoOf(M.startedMs),
      meter: M.ready ? 'on' : 'off',
      reason_off: M.off,
      claude_code: ver ? ver.version : null,
      claude_code_base: ver && ver.base ? ver.base : null,
      surface: e && e.surface ? e.surface : null,
      interactive: M.interactive,
      ...(serverMode() ? { forecast_source: 'server' } : {}),
      card_sha256: PIN_CARD.slice(0, 16),
    }
    await $.fs.write(pathIn(M.home, DATA_DIR, 'status.json'), JSON.stringify(status, null, 1) + '\n')
  } catch (err) {
    countError($, 'status.write', err)
  }
}

function takeUsage(u) {
  M.usage = {
    rateLimits: Array.isArray(u.rateLimits) ? u.rateLimits : [],
    contextTokens: u.context && typeof u.context.tokens === 'number' ? u.context.tokens : undefined,
  }
  if (SAVINGS_MODES_ENABLED || USAGE_REPORTS_ENABLED) usageSession.reading(M.usage.rateLimits, M.nowMs, State.getSetting('planType'), savingsBilling(currentLimits(M.nowMs)))
}



async function maybeBootstrap($, force) { const turns = await safe($.session.turns()); const known = force === true || typeof turns === 'number' && turns > 0; T.historyKnown = known; M.boot = known ? 'failed' : 'none' }









async function onSubmit($, e) {
  const kind = e.origin && e.origin.kind
  if (!isHumanKind(kind)) return null
  if (State.getSetting('sessionEstimates') === true) T.agentRun ||= TaskState.newAgentRunState(T.measured)
  const got = await Promise.all([safe($.clock.now()), safe($.session.id())])
  const nowMs = typeof got[0] === 'number' ? got[0] : M.nowMs
  M.nowMs = nowMs
  if (syncSession(got[1])) {

    M.bootAsOf = nowMs
    await maybeBootstrap($, true)
  }
  const usage = await safe($.session.usage())
  if (usage) takeUsage(usage)

  const prev = usage ? M.usage.contextTokens : T.lastMainCtx === null ? undefined : T.lastMainCtx


  const estimate = prev === undefined && M.interactive ? safe($.session.usage({ breakdown: 'summary' })) : null
  const chars = typeof e.text === 'string' ? e.text.length : 0
  const pend = noteSubmit(T, { kind, nowMs, chars })
  return { pend, tracker: T, nowMs, chars, prev, estimate }
}



async function onSubmitLate($, e, sub) { return null }


function windowEstimate(u) {
  const b = u && u.context && u.context.breakdown
  const n = b && typeof b.totalTokens === 'number' ? b.totalTokens : undefined
  return n !== undefined && Number.isFinite(n) && n >= 0 ? n : undefined
}

async function settingsEffort($) {
  try {
    const s = await $.settings.read()
    const lv = s && typeof s.effortLevel === 'string' ? s.effortLevel : null
    return lv ? effortClass(lv) : null
  } catch (_) {
    return null
  }
}


function syncSession(sid) {
  if (typeof sid !== 'string' || sid === '') return false
  if (M.sessionId === null) {
    M.sessionId = sid
    if (M.boot !== 'idle') return false
    noteNewSession()
    return true
  }
  if (sid !== M.sessionId) {
    resetForNewSession(sid)
    noteNewSession()
    return true
  }
  return false
}





function noteNewSession() {
  const why = M.endReason
  M.endReason = null
  if (why === 'clear') M.effortTried = false
  else if (why !== null) {
    T.historyKnown = true
    T.resumed = true
    M.provisionalKnown = true
  }
}

function resetForNewSession(sid) {
  T.costAsk?.close()
  T = newTracker()
  M.sessionId = sid
  M.bootAsOf = M.nowMs
  M.costTranscriptPath = null
  M.costTranscriptFiles = new Map()
  M.lastMainReply = null
  M.costReadChain = Promise.resolve()
  M.epoch += 1
  M.readEpoch += 1
  M.read = { state: 'idle', data: null, note: '' }
  M.series = []
  M.boot = 'idle'
  M.lastPlan = ''
  M.provisionalKnown = false
}




async function stepBegin($, e, book = { tracker: T, meter: M }) {
  const nowMs = await $.clock.now()
  book.meter.nowMs = nowMs
  if (book.tracker === T && book.meter.sessionId === M.sessionId) M.nowMs = nowMs
  const key = String(e.turnId) + ':' + String(e.index) + ':' + (e.agentId ? String(e.agentId) : '')
  noteStepStart(e, key, nowMs, book)
  $.ui.invalidate('ui.render')
  return key
}

function noteStepStart(e, key, nowMs, book = { tracker: T, meter: M }) {
  onStepStart(book.tracker, { key, agentId: e.agentId, model: e.model, effort: e.effort, nowMs, modelClass: modelClass(e.model), effortClass: effortClass(e.effort) })
  const pending = book.tracker.inflight.get(key)
  if (pending) pending.agentRunsPrivate = State.getSetting('sessionEstimates') !== true || State.getSetting('usageReporting') !== 'on'
  if (!e.agentId) {
    book.meter.sent = { model: e.model, effort: e.effort === undefined ? null : e.effort }
    if (book.tracker === T && book.meter.sessionId === M.sessionId) M.sent = book.meter.sent
  }
}

async function stepEnd($, e, key, result, begun = {}, book = { tracker: T, meter: M, router: R, runtime: RM, helpers: usageHelpers }) {
  const { tracker, meter, router, runtime, helpers } = book
  const current = () => tracker === T && meter.sessionId === M.sessionId
  const nowMs = await $.clock.now()
  meter.nowMs = nowMs
  if (current()) M.nowMs = nowMs
  const u = result && result.usage && typeof result.usage === 'object' ? result.usage : null
  const model = (u && u.model) || e.model

  const advisorCalls = advisorCallsIn(result)
  const priced = u ? meter.pricer.price(model, u, { main: !e.agentId, passes: advisorCalls + 1 }) : null


  const price = priced === null ? null : booked(priced, advisorCalls)

  const mainCtx = u && !e.agentId ? mainPass(u, model, advisorCalls).ctx : undefined

  const helper = e.agentId && helpers.get(e.agentId)
  const named = u?.speed === 'fast' ? { model, effort: e.effort } : helper ? { model: helper.model, effort: helper.effort } : begun.rec?.named || begun.namedOriginal || { model: e.model, effort: e.effort }
  const skipped = u?.speed === 'fast' || begun.fastMode === true || !!(begun.rec?.localSkipped || begun.rec?.reason === 'trivial_turn' || (!begun.rec && !router.last?.routed))
  const switched = u?.speed === 'fast' ? false : helper ? !!(helper.routed || helper.prev?.routed) : !e.agentId && !skipped && !!(begun.changed || router.last?.routed)
  const settingsTtl = ttlIsKnown(runtime.ttl || {}, meter.usage?.rateLimits) ? cacheTtlMs({ ...(runtime.ttl || {}), onSubscription: onSubscription(meter.usage?.rateLimits, nowMs) }) : null
  const writeTtl = e.agentId ? 300 : (latestCacheWriteTtlMs(u, model) ?? router.observedCacheTtlMs ?? settingsTtl ?? (router.ttlKnown ? router.ttlMs : null)) / 1000 || null
  const rebuildUsd = rebuildDebit(meter.pricer, { named, usage: u, prev: e.agentId ? helper?.prev : router.last,
    startMs: begun.startMs ?? nowMs, ttlMs: router.last?.ttlMs ?? (router.ttlKnown ? router.ttlMs : 3600000), switched, writeTtl, advisorCalls })
  const measureOptions = { model, effort: e.effort, named, main: !e.agentId, advisorCalls, writeTtl, switched,
    excludeSavings: !!e.agentId && !(typeof named.effort === 'string' && named.effort.length || Number.isFinite(named.effort)),
    rebuildUsd, skipped: e.agentId ? !switched : skipped, prev: e.agentId ? helper?.prev : router.last,
    startMs: begun.startMs ?? nowMs, ttlMs: router.last?.ttlMs ?? (router.ttlKnown ? router.ttlMs : 3600000) }
  const measured = u ? measureCall(meter.pricer, { ...measureOptions, usage: u }) : null
  begun.measured = measured
  const privateStep = tracker.inflight.get(key)?.agentRunsPrivate
  onStepEnd(tracker, { key, agentId: e.agentId, rec: begun.rec, usage: u, measureOptions, model, effort: e.effort, hasUsage: price !== null, price, measured, mainCtx, nowMs, modelClass: modelClass(model), effortClass: effortClass(e.effort),
    usageComplete: !!u && ['input_tokens', 'output_tokens', 'cache_read_input_tokens', 'cache_creation_input_tokens'].every((k) => Number.isSafeInteger(u[k]) && u[k] >= 0),
    ...(typeof rtOutcomeStamp === 'function' ? rtOutcomeStamp(router, meter, begun) : {}) })
  if (privateStep) {
    markAgentRunsPrivate(tracker, getCostCalls(tracker))
    tracker.agentRunsConsentOff = State.getSetting('sessionEstimates') !== true || State.getSetting('usageReporting') !== 'on'
  }
  if (tracker.cur && tracker.cur.human) noteSeries(meter.series, tracker.cur.idx, tracker.cur.usd)
  $.ui.invalidate('ui.render')
}



async function syncCostTranscript($, path, agentId = null) {
  if (!M.ready || M.quiet) return
  const tracker = T, meter = M, router = R, homeSeg = T.cur, readAtMs = M.nowMs
  const source = agentId || 'main'
  const run = async () => {
    if (tracker !== T || meter !== M || router !== R) return
    const existing = getCostSourceCalls(tracker, source)
    const binding = agentId ? tracker.costSources.get(source) : null
    const latest = existing.slice().reverse().find(c => c.seg === homeSeg)
    const currentScope = { seg: binding?.seg || homeSeg, rec: agentId ? binding?.rec : latest?.rec,
      ranges: [{ startMs: latest?.measureOptions?.startMs ?? homeSeg?.startMs ?? readAtMs, endMs: readAtMs + 1 }] }
    const applyRecords = (before) => {
      const byRec = new Map([...before.keys()].map(rec => [rec, []]))
      for (const c of getCostCalls(tracker)) {
        if (!c.rec || !c.measured) continue
        const list = byRec.get(c.rec) || []
        list.push({ model: c.model, usage: c.usage, pricer: meter.pricer, measured: c.measured })
        byRec.set(c.rec, list)
      }
      const missing = new Set(getCostMissingScopes(tracker).flatMap(scope => scope.recs))
      for (const [rec, entries] of byRec) {
        replaceRecMeasurements(rec, entries)
        if (missing.has(rec)) {
          rec.actualPriced = false; rec.priced = false
          rec.measuredMissing = [...new Set(rec.measuredMissing.concat('transcript_usage'))]
        }
        if (rec.done && (rec.counted || rec.reason === 'carried_forward' || recSaving(rec) < 0)) {
          router.counters.savedUsd = (router.counters.savedUsd || 0) - (before.get(rec) || 0) + (recSaving(rec) || 0)
        }
      }
    }
    const before = new Map(getCostCalls(tracker).filter(c => c.rec).map(c => [c.rec, recSaving(c.rec)]))
    const missingCurrent = () => {
      const retained = getCostMissingScopes(tracker).find(scope => scope.source === source)
      markCostSourceMissing(tracker, source, { ...currentScope,
        segments: retained?.segments || [], recs: retained?.recs || [],
        ranges: (retained?.ranges || []).concat(currentScope.ranges) })
      if (currentScope.rec && !before.has(currentScope.rec)) before.set(currentScope.rec, recSaving(currentScope.rec))
      applyRecords(before)
    }
    if (typeof path !== 'string' || !path.endsWith('.jsonl')) {
      if (agentId) missingCurrent()
      return
    }
    try {
      const files = meter.costTranscriptFiles || (meter.costTranscriptFiles = new Map())
      const read = await readTranscriptUsage({ run: (argv, options) => $.process.run(argv, options), readSettings: (source) => $.settings.read({ source }) }, path,
        { sinceMs: meter.bootAsOf, asOfMs: readAtMs, state: files.get(path), helper: !!agentId })
      if (tracker !== T || meter !== M || router !== R) return
      if (read.state) {
        files.set(path, read.state)
        if (!agentId) {
          meter.lastMainReply = read.state.lastMain ?? null
          rtUpdateFastMode(fastAccess($))
        }
      }
      if (read.skipped) {
        if (read.reason !== 'reader_unavailable') missingCurrent()
        return
      }
      const matched = new Set()
      const hasGap = read.issues.some(issue => issue.kind === 'transcript_gap')
      const byId = new Map(existing.filter(row => row.messageId).map(row => [row.messageId, row]))


      const windows = existing.map((row, index) => ({ row, index }))
        .filter(({ row }) => !row.messageId && Number.isFinite(row.measureOptions?.startMs))
        .sort((a, b) => a.row.measureOptions.startMs - b.row.measureOptions.startMs)
      const heap = [], byTime = new Map()
      const push = entry => {
        let i = heap.length
        heap.push(entry)
        while (i > 0) {
          const parent = (i - 1) >>> 1
          if (heap[parent].index <= entry.index) break
          heap[i] = heap[parent]; i = parent
        }
        heap[i] = entry
      }
      const pop = () => {
        const first = heap[0], last = heap.pop()
        if (heap.length) {
          let i = 0
          while (i * 2 + 1 < heap.length) {
            let child = i * 2 + 1
            if (child + 1 < heap.length && heap[child + 1].index < heap[child].index) child += 1
            if (heap[child].index >= last.index) break
            heap[i] = heap[child]; i = child
          }
          heap[i] = last
        }
        return first
      }
      let windowIndex = 0
      for (const call of read.calls.filter(c => !byId.has(c.messageId) && Number.isFinite(c.ms)).sort((a, b) => a.ms - b.ms)) {
        while (windowIndex < windows.length && windows[windowIndex].row.measureOptions.startMs <= call.ms) push(windows[windowIndex++])
        while (heap.length && heap[0].row.nowMs < call.ms) pop()
        if (heap.length) byTime.set(call, pop().row)
      }
      const reserved = new Set(read.calls.map(c => byId.get(c.messageId) || byTime.get(c)).filter(Boolean))
      const plan = agentId ? router.subagentRecent?.find(r => r.agent_id === agentId) : null
      const calls = read.calls.map((c, i) => {


        const old = byId.get(c.messageId) || byTime.get(c) ||
          (!hasGap && !reserved.has(existing[i]) && !matched.has(existing[i]) ? existing[i] : null)
        if (old) matched.add(old)
        const named = old?.measureOptions?.named || (agentId ? plan?.named : old?.rec?.named) || { model: c.model, effort: c.effort }
        const options = { ...(old?.measureOptions || { named, main: !agentId, effort: c.effort, writeTtl: agentId ? 300 : null,
          skipped: true, switched: false }),
          excludeSavings: !!agentId && !(typeof named.effort === 'string' && named.effort.length || Number.isFinite(named.effort)) }
        const costSignature = JSON.stringify([c.model, c.usage, options])
        const unchanged = old?.costSignature === costSignature
        const rebuildUsd = unchanged ? null : rebuildDebit(meter.pricer, { ...options, usage: c.usage })
        const measured = unchanged ? old.measured : measureCall(meter.pricer, { ...options, model: c.model, usage: c.usage, rebuildUsd })
        const price = unchanged ? old.price : booked(meter.pricer.price(c.model, c.usage,
          { main: !agentId, passes: (options.advisorCalls || 0) + 1 }), options.advisorCalls)
        return { ...c, measured, price, measureOptions: options, costSignature,
          key: old?.key || source + ':message:' + c.messageId, ...(old ? { rec: old.rec } : {}), nowMs: c.ms ?? meter.nowMs }
      })
      reconcileCostCalls(tracker, { source, agentId, calls, nowMs: meter.nowMs })
      if (read.issues.length) {
        const retained = getCostMissingScopes(tracker).find(scope => scope.source === source)
        const scope = { segments: retained?.segments || [], recs: retained?.recs || [], ranges: retained?.ranges || [] }
        const facts = getCostSourceCalls(tracker, source)
        const segments = [...new Set(tracker.recent.concat(tracker.cur ? [tracker.cur] : [], facts.map(c => c.seg)).filter(Boolean))]
          .sort((a, b) => a.startMs - b.startMs)
        const at = (ms) => segments.slice().reverse().find(seg => ms >= seg.startMs && ms <= meter.nowMs)
        for (const issue of read.issues) {


          if (issue.history && !agentId) continue
          if (agentId) {
            if (binding?.seg) scope.segments.push(binding.seg)
            if (binding?.rec) scope.recs.push(binding.rec)
            continue
          }
          if (issue.kind === 'transcript_gap') {
            const startMs = Number.isFinite(issue.beforeMs) ? issue.beforeMs + 1 : meter.bootAsOf
            const observedEnd = (issue.observedAtMs ?? readAtMs) + 1
            const endMs = Number.isFinite(issue.afterMs) ? Math.min(issue.afterMs, observedEnd) : observedEnd
            if (endMs <= meter.bootAsOf) continue
            scope.ranges.push({ startMs: Math.max(startMs, meter.bootAsOf), endMs })


            for (const fact of facts) {
              const started = fact.measureOptions?.startMs ?? fact.seg?.startMs
              if ((Number.isFinite(started) && started >= startMs && started < endMs) ||
                  (Number.isFinite(fact.nowMs) && fact.nowMs >= startMs && fact.nowMs < endMs)) {
                if (fact.seg) scope.segments.push(fact.seg)
                if (fact.rec) scope.recs.push(fact.rec)
              }
            }
            const endpoint = facts.find(c => c.nowMs === issue.afterMs)
            if (endpoint?.rec && issue.afterMs <= observedEnd && (!endpoint.rec.done || endpoint.rec.submitMs >= startMs)) {
              if (endpoint.seg) scope.segments.push(endpoint.seg)
              scope.recs.push(endpoint.rec)
            }
            continue
          }
          const startMs = Number.isFinite(issue.ms) ? issue.ms : issue.beforeMs
          const endMs = Number.isFinite(issue.ms) ? issue.ms + 1 : Math.min(
            Number.isFinite(issue.afterMs) ? issue.afterMs : Infinity, (issue.observedAtMs ?? readAtMs) + 1)
          if (!Number.isFinite(startMs)) {
            if (currentScope.seg) scope.segments.push(currentScope.seg)
            if (currentScope.rec) scope.recs.push(currentScope.rec)
            scope.ranges.push(...currentScope.ranges)
            continue
          }
          if (endMs <= meter.bootAsOf) continue
          scope.ranges.push({ startMs: Math.max(startMs, meter.bootAsOf), endMs })
          const seg = at(startMs)
          if (seg) scope.segments.push(seg)


          if (Number.isFinite(issue.ms) && seg) {
            const prior = facts.filter(c => c.seg === seg && (c.measureOptions?.startMs ?? c.nowMs) <= issue.ms)
              .sort((a, b) => (a.measureOptions?.startMs ?? a.nowMs) - (b.measureOptions?.startMs ?? b.nowMs)).at(-1)
            if (prior?.rec) scope.recs.push(prior.rec)
          }
        }
        if (scope.segments.length || scope.recs.length || scope.ranges.length) markCostSourceMissing(tracker, source, scope)
      }
      applyRecords(before)
      $.ui.invalidate('ui.render')
    } catch (_) {
      if (tracker === T && meter === M && router === R) missingCurrent()
    }
  }
  meter.costReadChain = (meter.costReadChain || Promise.resolve()).then(run, run)
  await meter.costReadChain
}




async function onComplete($, e) {
  const nowMs = await $.clock.now()
  M.nowMs = nowMs
  const r = onTurnComplete(T, { agentId: e.agentId, nowMs, isAborted: e.isAborted, durationMs: e.durationMs })
  $.ui.invalidate('ui.render')
  if (!r.isMain || !r.seg) return null
  const seg = r.seg

  if (seg.k === 0 || !M.interactive) return null


  return null
}

async function onMeasure($, e) { M.nowMs = await $.clock.now(); takeUsage(e); $.ui.invalidate('ui.render') }

async function onEnd($, e) {
  try {
    const nowMs = await $.clock.now()
    M.nowMs = nowMs
    await flushRows($, nowMs)
  } finally {
    if (e.reason === 'clear' || e.reason === 'resume') {
      resetForNewSession(null)
      M.endReason = e.reason
    }
  }
}





const r6 = (x) => (typeof x === 'number' && Number.isFinite(x) ? Math.round(x * 1e6) / 1e6 : null)






async function flushRows($, nowMs) {}


async function queueWrite($, rows, nowMs) {}











function countError($, where, err) {
  M.errors += 1
  if (M.home) {
    const nowMs = typeof M.nowMs === 'number' && M.nowMs > 0 ? M.nowMs : Date.now()
    M.errQueue.push(isoOf(nowMs) + ' ' + where + ' ' + safeErr(err, [pluginKey(), validKey(pluginKey())]) + '\n')
    if (M.errQueue.length > 50) M.errQueue.shift()
  }
  if (M.errors >= MAX_ERRORS && !M.quiet) {
    M.quiet = true
    say($, NOTICE.quiet)
  }
}

async function flushErrors($) {
  if (M.errQueue.length > 0) {
    const lines = M.errQueue.join('')
    M.errQueue = []
    try {
      const path = pathIn(M.home, DATA_DIR, 'errors.log')
      const run = async () => {
        let text = ''
        if (await $.fs.exists(path)) text = await $.fs.read(path)
        await $.fs.write(path, tailLines(text + lines, ERROR_LOG_CAP))
      }
      M.errChain = M.errChain.then(run, run)
      await M.errChain
    } catch (_) {

    }
  }
  if (RM.errQueue.length > 0) {
    const lines = RM.errQueue.join('')
    RM.errQueue = []
    try {
      const path = pathIn(RM.home, RT_DIR, 'errors.log')
      const run = async () => {
        let text = ''
        if (await $.fs.exists(path)) text = await $.fs.read(path)
        await $.fs.write(path, tailLines(text + lines, ERROR_LOG_CAP))
      }
      RM.errChain = RM.errChain.then(run, run)
      await RM.errChain
    } catch (_) {

    }
  }
}




async function ensureInteractive($) {
  if (M.interactive) return true
  const s = await safe($.session.surfaces())
  if (Array.isArray(s) && s.length > 0) {
    M.interactive = true
    await rtAutoArm($)
    $.ui.invalidate('ui.render')
  }
  return M.interactive
}


function say($, text) {
  if (!M.interactive) return
  try {
    if (text === TEXT.quiet) {
      if (R.failureNotices.has('quiet')) return
      R.failureNotices.add('quiet')
    }
    void safe($.ui.log(displayText(text)))
  } catch (_) {

  }
}

function safe(p) {
  return Promise.resolve(p).then(
    (v) => v,
    () => undefined,
  )
}

function parseJson(text) {
  try {
    return JSON.parse(text)
  } catch (_) {
    return null
  }
}











async function onCostRead($, e) { await ensureInteractive($); M.tab = 'cost'; M.read = { state: 'ready', data: { ok: true, totals: { usd: T.usd, calls: T.calls, main_calls: T.mainCalls, helper_calls: T.helperCalls, unpriced_calls: T.unpriced } }, note: '' }; await $.ui.open({ id: PANE, title: 'Measured cost', focus: true, closeOnEscape: true }); return {} }








function currentMeterView(isWorking) { return meterView({ working: !!(isWorking && T.cur), seg: isWorking ? T.cur : null, rem: null, totals: { usd: T.usd, calls: T.calls, activeMs: T.activeMs }, rateLimits: M.usage.rateLimits, promptUsd: M.series }) }



function currentRouting() {
  try {
    return routingState(R, Math.max(M.nowMs, RM.nowMs))
  } catch (_) {
    return ROUTING_OFF
  }
}


function bandRouting() {
  const r = currentRouting()
  return R.armed || r.status === 'paused_plan' ? r : ROUTING_OFF
}
const ROUTING_OFF = { v: 1, status: 'off', pause_until: null, named: null, current: null, session: null, last_error: null }





function rtTaskContext(context) {
  if (!RM.task) RM.task = { level10: 10, streak: 0, origin: 'none', risk: 0 }
  if (RM.unseenHistory && !RM.taskEvidence && Number.isFinite(context)) {
    RM.task.level10 = Math.max(RM.task.level10, Math.round(TaskState.contextPrior(context)))
    RM.task.origin = 'context'
  }
  R.task = RM.task
}
function rtCrossCheckCache(router, runtime, nowMs) {
  const facts = runtime.resumeFacts
  if (!router.last || !facts) return
  if (facts.prompt_cache_likely_expired || Number.isFinite(facts.seconds_since_last_response) &&
      Math.abs(nowMs - router.last.endMs - facts.seconds_since_last_response * 1000) > 5000) router.last.cachedPrefix = 0
}
async function rtRestoreTask($, sid) {
  if (typeof sid !== 'string' || !/^[a-zA-Z0-9_-]{1,64}$/.test(sid)) return
  const runtime = RM, router = R
  runtime.seedJob = null
  runtime.taskEpoch = (runtime.taskEpoch || 0) + 1
  if (runtime.loadedSid && runtime.loadedSid !== sid) {
    runtime.typedPrompts = []
    runtime.explicitModel = null
    runtime.explicitEffort = null
    runtime.modelEpoch = 0
    runtime.effortEpoch = 0
    runtime.carryEffort = null
    runtime.restoredProvenance = null
    runtime.byTurn = new Map()
    runtime.taskTurns = new Map()
    runtime.pending = null
    runtime.requestEpoch += 1
    runtime.unseenHistory = false
    try {
      const turns = await $.session.turns()
      runtime.unseenHistory = typeof turns === 'number' && turns > 0
    } catch (_) {}
    router.last = null
    router.named = null
    router.current = null
    router.lastAppliedPick = null
    router.agentPicks.clear()
    clearRouteHold(router)
  }
  runtime.loadedSid = sid
  runtime.task = { level10: 10, streak: 0, origin: 'none', risk: 0 }
  runtime.taskEvidence = false
  runtime.taskUndos = 0
  runtime.taskWork = TaskState.newWork()
  runtime.taskEdits = new Set()
  runtime.bound = null
  runtime.prompts = 0
  if (TASK_FACTS_ENABLED) {
    try {
      const turns = await $.session.turns()
      if (Number.isSafeInteger(turns) && turns > 0) runtime.prompts = Math.min(100000, turns)
    } catch (_) {}
  }
  runtime.previousPrompt = null
  runtime.lighterPick = null
  const nowMs = await $.clock.now()
  let saved = null
  try {
    const path = pathIn(runtime.home, RT_DIR, 'sessions.json')
    if (await $.fs.exists(path)) {
      const text = await $.fs.read(path)
      saved = TaskState.sessionRecord(text, sid, nowMs)
    }
  } catch (_) {}
  if (RM !== runtime || R !== router || runtime.loadedSid !== sid) return
  if (saved) {
    router.last = saved.last || null
    router.named = saved.named || null
    router.observedCacheTtlMs = saved.observedCacheTtlMs
    router.compactions = saved.compactions

    const issued = Object.hasOwn(saved.belief, 'issuedLevel10') ? {} : { issuedLevel10: null, issuedStreak: 0 }
    runtime.task = TaskState.fold({ ...saved.belief, ...issued, origin: 'restored' }, TaskState.newWork(), { idleS: Math.max(0, (nowMs - (saved.updatedMs || saved.last?.endMs || nowMs)) / 1000), completed: false })
    runtime.taskEvidence = !['none', 'context'].includes(saved.belief.origin)
    runtime.taskWork = saved.work || TaskState.newWork()
    runtime.restoreObservedPending = true
    runtime.bound = saved.bound
    runtime.lighterPick = saved.lighterPick || (saved.last?.routed && belowNamed(saved.last, saved.named) ? { model: saved.last.model, effort: saved.last.effort } : null)
    runtime.prompts = Math.max(runtime.prompts, saved.prompts || 0)
    runtime.restoredProvenance = { ...saved.provenance, model: saved.named?.model, effort: saved.named?.effort }
    runtime.lastTaskMs = nowMs
    rtCrossCheckCache(router, runtime, nowMs)
  } else if (runtime.unseenHistory) {
    const seedEpoch = runtime.taskEpoch
    runtime.seedJob = (async () => {
      try {
        const messages = await $.session.messages()
        if (RM !== runtime || R !== router || runtime.loadedSid !== sid || runtime.taskEpoch !== seedEpoch) return
        const seed = TaskState.scanSeed(messages)
        if (seed.steps || seed.edits || seed.agents || seed.f2 || seed.f3) {
          runtime.task = TaskState.fold({ level10: Math.max(runtime.task?.level10 || 10, Math.round(TaskState.contextPrior(runtime.resumeFacts?.context_tokens || 0))), streak: 0, origin: 'seeded' }, seed, { completed: false })
          runtime.taskEvidence = true
          router.task = runtime.task
        }
      } catch (_) {}
    })()
  }
  router.task = runtime.task
}
async function rtWriteTask($, router, path, sid, record, nowMs, closing = false) {

  return writeSessionStore({ ...iqAccess($), sessionFiles: {
    exists: (path) => $.fs.exists(path),
    read: (path) => $.fs.read(path),
    write: (path, text) => $.fs.write(path, text),
  } }, { sid, record, nowMs }, () => router.armed || closing)
}
function rtTaskTier() {
  const task = RM.task
  if (!task) return 'complex'
  return TaskState.tierOf(task.level10 / 10 + TaskState.margin(task.risk || 0, 0, false))
}
function rtTaskUndo() {
  if (!RM.task) return
  RM.taskUndos = Math.min(9, (RM.taskUndos || 0) + 1)
  RM.taskEpoch = (RM.taskEpoch || 0) + 1
  RM.task = TaskState.fold(RM.task, TaskState.newWork(), { undo: 1, completed: false })
  R.task = RM.task
}
function rtUndoRaise(dimension, value) {
  if (RM.downgradeAt == null && !RM.lighterPick) return
  const previous = RM.lighterPick || R.current?.choice || R.lastAppliedPick?.choice
  if (!previous) return
  const changed = { ...previous, [dimension]: value }
  if (!belowNamed(previous, changed)) return
  if (RM.downgradeAt != null && RM.prompts - RM.downgradeAt <= 2) rtTaskUndo()
  RM.bound ||= { model: null, effort: null }
  RM.bound[dimension] = value
}
function rtBoundRejects(choice) {
  const bound = RM.bound
  if (!bound) return false
  return belowNamed(choice, { model: bound.model || choice.model, effort: bound.effort ?? null })
}
function rtTaskPrompt(text, nowMs) {
  RM.prompts = Math.min(100000, (RM.prompts || 0) + 1)
  if (RM.task && RM.lastTaskMs) RM.task = TaskState.fold(RM.task, TaskState.newWork(), { idleS: Math.max(0, (nowMs - RM.lastTaskMs) / 1000), completed: false })
  if (RM.task) for (const key of ['k1', 'k2', 'k3']) {
    if (RM.task[key] != null) RM.task[key] = Math.min(100000, RM.task[key] + 1)
    if (typeof TASK_FACTS_ENABLED !== 'undefined' && TASK_FACTS_ENABLED && RM.taskWork?.[key] != null) RM.taskWork[key] = Math.min(100000, RM.taskWork[key] + 1)
  }
  const words = new Set((String(text || '').toLowerCase().match(/[\p{L}\p{N}]+/gu) || []))
  if (RM.downgradeAt != null && RM.prompts - RM.downgradeAt <= 2) {
    const old = RM.previousPrompt
    const union = old ? new Set([...old.words, ...words]) : new Set()
    const overlap = old && union.size ? [...words].filter(w => old.words.has(w)).length / union.size : 0
    if (old && nowMs - old.atMs < 90000 && (overlap >= 0.6 || /\b(?:no|still|again|try again|that's wrong|didn't work)\b/i.test(text || ''))) rtTaskUndo()
    if (/\bultrathink\b/i.test(text || '')) { rtTaskUndo(); RM.bound = { ...RM.bound, effort: 'max' } }
  }
  RM.previousPrompt = { words, atMs: nowMs }
}
function rtTaskSpawn(e) {
  const turn = RM.taskTurns?.get(e.turnId) || [...(RM.taskTurns?.values() || [])].at(-1)
  if (turn && turn.active && R.armed) {
    turn.work.agents = Math.min(999, turn.work.agents + 1)
    if (RM.taskWork) RM.taskWork.agents = Math.min(999, RM.taskWork.agents + 1)
  }
}
async function rtTaskStep($, e, result, begun) {
  const main = e.agentId == null
  const turn = RM.taskTurns?.get(e.turnId) || (!main ? [...(RM.taskTurns?.values() || [])].at(-1) : null)
  if (!turn || !turn.active || !R.armed || turn.router !== R || turn.runtime !== RM) return
  RM.taskEpoch = (RM.taskEpoch || 0) + 1
  TaskState.noteStep(turn.work, turn.edits, { main, toolUses: result?.toolUses,
    outputTokens: result?.usage?.output_tokens || 0, permissionMode: RM.permissionMode })
  RM.taskWork ||= TaskState.newWork()
  RM.taskEdits ||= new Set()
  TaskState.noteStep(RM.taskWork, RM.taskEdits, { main, toolUses: result?.toolUses, outputTokens: result?.usage?.output_tokens || 0, permissionMode: RM.permissionMode })

  if (TaskState.workLevel(RM.taskWork) >= 70) RM.taskEvidence = true
  if (!RM.unseenHistory || RM.taskEvidence) RM.task.origin = 'live'
  const workBelief = TaskState.fold(RM.task, RM.taskWork, { completed: false })
  RM.task = workBelief
  R.task = RM.task
  const rec = begun.rec
  if (!main || !rec || rec.phase !== 'applied' || rec.userOverride || !belowNamed(rec.choice, rec.named)) return
  const l3 = belowNamed(begun.e2, rec.named) && (result?.toolUses || []).map(use => classify({ tool: use.name || use.tool, input: use.input })).find(value => value.level === 3)
  const why = l3 ? 'l3' : turn.work.agents >= 2 ? 'agents' : turn.work.edits >= 5 ? 'edits' : null
  if (why && !rec.escalated) rec.escalated = { at_step: Math.max(0, e.index + 1), why }
  if (l3) {
    const row = actRow(rec, { nowMs: await $.clock.now(), sessionId: turn.sid, level: 3, rule: l3.rule,
      stepModel: begun.e2.model, named: rec.named, attended: ['default', 'acceptEdits', 'plan'].includes(RM.permissionMode) })
    if (row) try { await rtAppendRows({ exists: path => $.fs.exists(path), read: path => $.fs.read(path), write: (path, text) => $.fs.write(path, text) }, [row], RM.nowMs) } catch (_) {}
  }

}
async function rtTaskComplete($, e) {
  const turn = RM.taskTurns?.get(e.turnId)
  if (!turn) return
  RM.taskTurns.delete(e.turnId)
  if (turn.router !== R || turn.runtime !== RM || !turn.active || !R.armed) return
  RM.taskEpoch = (RM.taskEpoch || 0) + 1
  const rec = RM.byTurn.get(e.turnId)
  const undo = (rec?.phase === 'applied' && belowNamed(rec.choice, rec.named) || RM.downgradeAt != null && RM.prompts - RM.downgradeAt <= 2) && (e.isAborted || e.reason === 'error' || turn.work.steps === 0)
  if (undo) RM.taskUndos = Math.min(9, (RM.taskUndos || 0) + 1)
  turn.work.turns = 1
  RM.taskWork ||= TaskState.newWork()
  RM.taskWork.turns = Math.min(64, RM.taskWork.turns + 1)
  RM.task = TaskState.fold(RM.task, RM.taskWork, { undo: undo ? 1 : 0, turnWork: turn.work })
  R.task = RM.task
  if (TaskState.workLevel(turn.work) >= 70) RM.taskEvidence = true
  RM.lastTaskMs = await $.clock.now()
  if (!R.armed) return
  const record = { belief: RM.task, work: RM.taskWork, last: R.last, named: R.named,
    provenance: { explicitModel: RM.explicitModel, explicitEffort: RM.explicitEffort }, bound: RM.bound, lighterPick: RM.lighterPick,
    observedCacheTtlMs: R.observedCacheTtlMs, compactions: R.compactions, prompts: RM.prompts }
  const runtime = RM, path = pathIn(RM.home, RT_DIR, 'sessions.json'), nowMs = RM.lastTaskMs
  const save = () => rtWriteTask($, turn.router, path, turn.sid, record, nowMs)
  runtime.chain = runtime.chain.then(save, save)
  try { await runtime.chain } catch (_) {}
}
async function rtDropTask($, allowWrite = R.armed) {
  const sid = RM.loadedSid, runtime = RM
  RM.taskEpoch = (RM.taskEpoch || 0) + 1
  RM.task = { level10: 10, streak: 0, origin: 'none', risk: 0 }
  RM.taskEvidence = false
  RM.taskUndos = 0
  RM.taskWork = TaskState.newWork()
  RM.taskEdits = new Set()
  RM.bound = null
  RM.previousPrompt = null
  RM.downgradeAt = null
  RM.lighterPick = null
  RM.unseenHistory = false
  R.task = RM.task
  if (!allowWrite || !sid || !RM.home) return
  const router = R, closing = !R.armed
  const path = pathIn(RM.home, RT_DIR, 'sessions.json'), nowMs = await $.clock.now()
  const save = () => rtWriteTask($, router, path, sid, null, nowMs, closing)
  runtime.chain = runtime.chain.then(save, save)
  try { await runtime.chain } catch (_) {}
}

async function rtStart($, e, previous = null) {
  R = newRouter()
  RM = newRuntime()

  try {
    const turns = await $.session.turns()
    RM.unseenHistory = typeof turns === 'number' && turns > 0
  } catch (_) {}
  RM.nowMs = await $.clock.now()
  RM.home = await trustedSettingsHome(iqAccess($))
  RM.cwd = e && typeof e.cwd === 'string' ? e.cwd : null
  RM.root = $.plugin.root
  let sid = null
  try { sid = await $.session.id() } catch (_) {}
  RM.sessionIdentity = sessionIdentity(e, sid)
  try { await rtRestoreTask($, sid) } catch (_) {}
  if (LIMIT_AWARE_ENABLED) {
    limitState = newLimitState(State.getLimitReading())
    limitObservationVersion += 1
    await refreshLimits($)
  }
  usageStart($)

  try {
    await $.command.register({ name: 'iq-route', description: "Route this session's model and thinking level with IQ: on, off, status or reset. Wait up to 7 s for the first route or after ten minutes without a route call, 4 s otherwise; IQ_ROUTER_DEADLINE_MS overrides.", argumentHint: 'on|off|status|reset|subagents on|off', immediate: true })
  } catch (err) {
    await rtNoteError($, 'session.start.command', err)
  }
  let problem = null
  try {
    problem = await rtLoadCard($)
  } catch (err) {
    problem = 'missing'
    await rtNoteError($, 'session.start.load', err)
  }
  if (problem !== null) {
    R.cardBad = true
    R.lastError = 'card_' + problem
    say($, TEXT.cardChanged)
    return
  }
  RM.ready = true
  await rtGates($)
  await rtAutoArm($)
  if (previous?.router.lastAppliedPick) {
    const fingerprint = await fingerprintKey(await readKey(iqAccess($)))
    const pick = sessionHandoffPick(previous, RM.sessionIdentity, await $.clock.now(), fingerprint)
    if (pick && await rtArm(armAccess($))) {
      R.lastAppliedPick = RM.handoffPick = pick
      if (previous.runtime.task) { RM.task = TaskState.fold(previous.runtime.task, previous.runtime.taskWork || TaskState.newWork(), { completed: false }); R.task = RM.task }
      for (const name of ['modelEpoch', 'effortEpoch', 'explicitModel', 'explicitEffort', 'carryEffort']) RM[name] = previous.runtime[name]
    } else if (!pick) say($, 'iq-route: the host did not provide a usable link to the running prompt. Its earlier pick was not carried.')
  }
}


async function rtAutoArm($) {
  const generation = sessionGeneration, intent = routingIntent, router = R, runtime = RM
  const sameSession = () => generation === sessionGeneration && intent === routingIntent && R === router && RM === runtime && !sessionOff
  const current = () => sameSession() && State.getSetting('keepRoutingOn') === true &&
    State.getSetting('routingEligible') !== false && State.getSetting('authBlocked') !== true
  if (KEEP_ROUTING_ON_ENABLED !== true || !M.interactive || !RM.ready || R.armed || !sameSession()) return false
  let settings = null
  try {
    const stored = await readDeviceSettings(iqAccess($))
    settings = stored === undefined ? {} : stored
  } catch (_) {}
  if (!sameSession() || settings === null) return false
  State.refreshRoutingConsent(settings)
  if (!current()) return false
  const armed = await rtArm(armAccess($), current)



  if (armed && !R.plan && !(LIMIT_AWARE_ENABLED && noUsage(Math.max(M.nowMs, RM.nowMs)))) {
    const epoch = RM.requestEpoch
    const live = () => sameSession() && R.armed && RM.requestEpoch === epoch
    if (!runtime.planProbe || runtime.planProbe.epoch !== epoch) {
      const probe = { epoch, job: null }
      probe.job = (async () => {
        try {
          const answer = await rtPlanCheck($, live)
          if (!answer || !live()) return answer
          R.plan = answer.plan
          noteRoutingUsage(R, answer.usage, await $.clock.now())
          if (isFreePlan(R.plan)) {
            await persistPlanRestriction('plan_required', iqAccess($), State)
            if (live()) { R.pause = { kind: 'plan' }; R.pauseNoted = false; $.ui.invalidate('ui.render') }
          }
          return answer
        } catch (_) { return null } finally { if (runtime.planProbe === probe) runtime.planProbe = null }
      })()
      runtime.planProbe = probe
    }
  }
  return armed
}


async function rtLoadCard($) {
  const c = await $.fs.read(pathIn(RM.root, CARD_FILE), { as: 'bytes' })
  const bytes = bytesFromBase64(c.base64)
  if ((await sha256Hex(bytes)) !== PIN_CARD) return 'changed'
  RM.pricer = makePricer(JSON.parse(utf8(bytes)))
  return null
}

const truthy = (v) => typeof v === 'string' && v.trim() !== '' && !['0', 'false', 'no', 'off'].includes(v.trim().toLowerCase())



async function rtGates($) {
  R.killed = await trafficOff(iqAccess($))
  const key = await readKey(iqAccess($))
  R.hasKey = typeof key === 'string' && key.trim() !== ''
  const cwd = (await safe($.session.cwd())) || RM.cwd
  if (typeof cwd === 'string' && cwd !== RM.cwd) usageSession.invalidateReporting()
  if (typeof cwd === 'string') RM.cwd = cwd
}


async function rtKillCheck($) {
  R.killed = await trafficOff(iqAccess($))
}

function armAccess($) {
  return { ...iqAccess($), cwd: () => $.session.cwd(), settings: () => $.settings.read(),
    force5m: () => $.env.get('FORCE_PROMPT_CACHING_5M'), envTtl: () => $.env.get('CLAUDE_CODE_PROMPT_CACHE_TTL'),
    oneHour: () => $.env.get('ENABLE_PROMPT_CACHING_1H'), invalidate: () => $.ui.invalidate('ui.render') }
}

async function rtArm(access, live = () => true) {
  const router = R, runtime = RM, requestEpoch = RM.requestEpoch
  const current = () => R === router && RM === runtime && RM.requestEpoch === requestEpoch && live()
  if (!RM.ready || !M.interactive || !RM.home || R.stopped || R.pause?.kind === 'plan' || isFreePlan(R.plan) || State.getSetting('routingEligible') === false || !current()) return false
  R.killed = await trafficOff(access)
  const key = await readKey(access)
  R.hasKey = typeof key === 'string' && key !== ''
  const cwd = await access.cwd()
  if (typeof cwd === 'string') RM.cwd = cwd
  if (R.killed || !R.hasKey || R.dirRefused || !current()) return false
  const destination = destinationFrom(await access.user())
  if (!destination.base) return false
  const settings = await access.settings()
  RM.ttl = { force5m: truthy(await access.force5m()), envTtl: await access.envTtl(),
    settingTtl: settings && typeof settings.promptCacheTtl === 'string' ? settings.promptCacheTtl : '', enable1h: truthy(await access.oneHour()) }
  if (!current() || await trafficOff(access) || !current() || R.stopped || R.pause?.kind === 'plan' || isFreePlan(R.plan) || State.getSetting('routingEligible') === false || await readKey(access) !== key || !current()) return false
  R.armed = true
  if (R.pause && R.pause.kind === 'auth') R.pause = null
  R.errorsOff = false
  R.errors = 0
  R.iqFails = 0
  access.invalidate()
  return true
}

function rtDisarm() {
  R.routeHold = null
  usageSession.invalidateReporting()
  RM.requestEpoch += 1
  R.armed = false
  if (R.current && !R.current.decided) settleNone(R, R.current, 'off', 'off')
  R.current = null
  R.named = null
  R.lastAppliedPick = null
  R.agentPicks.clear()
}


async function rtReadTtl($) {
  const force = await safe($.env.get('FORCE_PROMPT_CACHING_5M'))
  const envTtl = await safe($.env.get('CLAUDE_CODE_PROMPT_CACHE_TTL'))
  const one = await safe($.env.get('ENABLE_PROMPT_CACHING_1H'))
  const s = await safe($.settings.read())
  return {
    force5m: truthy(force),
    envTtl: typeof envTtl === 'string' ? envTtl.trim() : '',
    settingTtl: s && typeof s.promptCacheTtl === 'string' ? s.promptCacheTtl : '',
    enable1h: truthy(one),
  }
}


async function rtSettings($) {
  RM.ttl = await rtReadTtl($)
}




async function rtNamedHint($, prompt = '') {
  const sessionModel = await safe($.session.model())
  const model = typeof sessionModel === 'string' && sessionModel !== '' ? sessionModel : R.named?.model
  const env = await safe($.env.get('CLAUDE_CODE_EFFORT_LEVEL'))
  const sources = {}
  for (const name of ['user', 'project', 'local', 'flag', 'policy']) sources[name] = effortSettings(await safe($.settings.read({ source: name })))
  const runtimeEffort = RM.explicitEffort ?? undefined
  const host = await readAliasHost({ version: () => $.session.version(), bedrock: () => $.env.get('CLAUDE_CODE_USE_BEDROCK'),
    vertex: () => $.env.get('CLAUDE_CODE_USE_VERTEX'), foundry: () => $.env.get('CLAUDE_CODE_USE_FOUNDRY'), baseUrl: () => $.env.get('ANTHROPIC_BASE_URL') })
  const modelExplicit = explicitModel({ env: await safe($.env.get('ANTHROPIC_MODEL')), sources, runtimeModel: RM.explicitModel,
    startupModel: model, resolveModel: value => resolveBase(value, model, host) }) !== null
  return { model, modelExplicit, ...effortFacts({ model, env, sources, runtimeEffort, runtimeExplicit: RM.explicitEffort != null, observedEffort: sameModel(R.named?.model, model) ? R.named?.effort : null, prompt }) }
}




const rtIsHuman = (e) => {
  return userOrigin(e)
}



async function rtFastMode(access, refresh = false) {
  if (!refresh) return RM.fastMode?.blocked === true
  const runtime = RM, meter = M
  runtime.fastMode ||= newFastMode()
  const sources = {}
  for (const source of ['policy', 'flag', 'local', 'project', 'user']) {
    try {
      const value = await access.readSettings(source)
      sources[source] = { fastMode: value?.fastMode, fastModePerSessionOptIn: value?.fastModePerSessionOptIn }
    } catch (_) {
      runtime.fastMode.settingsReadErrors = (runtime.fastMode.settingsReadErrors || 0) + 1
      if (!runtime.fastMode.settingsErrorNoted) {
        runtime.fastMode.settingsErrorNoted = true
        access.note('IQ Code: fast-mode settings read errors: ' + runtime.fastMode.settingsReadErrors + '.')
      }
    }
  }
  let model = null, disabled
  try { const main = await access.readMainModel(); model = resolveBase(main, main) } catch (_) {}
  try { disabled = await access.disabled() } catch (_) {}
  if (typeof meter.costTranscriptPath === 'string' && typeof access.run === 'function' && !meter.quiet) {
    const refreshUsage = async () => {
      if (runtime !== RM || meter !== M) return
      const files = meter.costTranscriptFiles || (meter.costTranscriptFiles = new Map())
      const read = await readTranscriptUsage(access, meter.costTranscriptPath, {
        sinceMs: meter.bootAsOf, asOfMs: meter.nowMs, state: files.get(meter.costTranscriptPath), helper: false,
      })
      if (runtime !== RM || meter !== M || read.skipped || !read.state) return
      files.set(meter.costTranscriptPath, read.state)
      meter.lastMainReply = read.state.lastMain ?? null
    }
    meter.costReadChain = (meter.costReadChain || Promise.resolve()).then(refreshUsage, refreshUsage)
    await meter.costReadChain
  }
  if (runtime !== RM || meter !== M) return true
  const settings = resolveFastSettings(sources)
  runtime.fastFacts = { settings, policyOff: settings.policyOff, disabled, model }
  return rtUpdateFastMode(access)
}

function rtUpdateFastMode(access) {
  const runtime = RM, meter = M
  runtime.fastMode ||= newFastMode()
  const wasFast = runtime.fastMode.active
  const blocked = observeFastMode(runtime.fastMode, { ...runtime.fastFacts, lastMain: meter.lastMainReply })
  if (wasFast !== runtime.fastMode.active) {
    R.last = null
    R.cacheStart = null
    R.cacheModels = {}
    R.cacheRestart = true
    R.cacheStartRead = true
    R.observedCacheTtlMs = null
  }
  if (blocked) {
    clearRouteHold(R)
    R.lastAppliedPick = null
    if (R.armed && !runtime.fastMode.noted) {
      runtime.fastMode.noted = true
      access.note(FAST_NOTE)
    }
  }
  return blocked
}

async function rtSubmit($, e) {
  try {
    const sid = await $.session.id()
    if (sid !== RM.loadedSid) await rtRestoreTask($, sid)
  } catch (_) {}
  if (!RM.ready || !R.armed || e.agentId != null || (!rtIsHuman(e) && !carryEligible(e))) return null
  if (e.turnId !== undefined) return null
  if (await rtFastMode(fastAccess($), true)) return null
  const nowMs = await $.clock.now()
  RM.nowMs = nowMs
  const taskRuntime = RM, taskRouter = R
  const acceptTask = () => {
    if (RM === taskRuntime && R === taskRouter && R.armed) {
      try { rtTaskPrompt(e.text, nowMs) } catch (_) {}
    }
  }
  if (carryEligible(e) || trivialTurn(e.text)) {
    const rec = newRecord(R, { nowMs, sessionModel: await safe($.session.model()) })
    rec.carry = carryEligible(e) ? carryPick(R, e) : null
    rec.effortHint = await rtNamedHint($, e.text)
    rec.local = { action: 'local', phase: 'kept', reason: 'trivial_turn', source: 'none', counted: false }
    const sub = { rec, prev: R.current, runtime: RM, router: R, skipped: true, acceptTask }
    R.current = rec
    RM.pending = rec
    return sub
  }
  await rtKillCheck($)
  try { if (R.routeHold && carryBelowTask({ tier: R.routeHold.tier }, rtTaskTier())) clearRouteHold(R) } catch (_) {}
  const holdBefore = R.routeHold ? { ...R.routeHold, choice: { ...R.routeHold.choice } } : null
  let plan = planSubmit(R, nowMs, R.ttlMs)
  if (plan.action === 'call') plan = fastSubmit(R, nowMs, e.text, R.routeHold ? await rtNamedHint($, e.text) : null) || plan
  else clearRouteHold(R)
  if (LIMIT_AWARE_ENABLED) {
    if (plan.reason === 'no_usage') {
      if (skippedNoUsage(nowMs)) say($, noUsageLine(R.limitFacts.next_reset))
    } else limitState.notice(nowMs)
  }
  if (plan.action === 'skip') return null

  if (plan.action === 'call' && typeof rtNoticeProactive === 'function') await rtNoticeProactive($)
  R.seq += 1
  R.deadlineMs = State.routeDeadline(M.sessionId, await safe($.env.get('IQ_ROUTER_DEADLINE_MS')), nowMs)
  const sessionModel = R.named ? null : await safe($.session.model())
  const rec = newRecord(R, { nowMs, sessionModel })
  if (typeof TASK_FACTS_ENABLED !== 'undefined' && TASK_FACTS_ENABLED) rec.taskPriorPrompts = RM.prompts || 0
  rec.counted = plan.counted
  if (rec.counted) R.counters.prompts += 1
  const sub = { rec, prev: R.current, runtime: RM, router: R, holdBefore }
  R.current = rec
  RM.pending = rec
  const text = typeof e.text === 'string' ? e.text : ''
  rec.taskSigma = typeof TaskState === 'undefined' ? 1 : TaskState.lexicalSigma(text)
  rec.taskRiskWords = /\b(?:deploy|release|publish|push|merge|migrate|rollback|delete|drop|prod|production|promote|secret|credential|billing|payment)\b/i.test(text)
  const runtime = RM
  const requestEpoch = RM.requestEpoch

  const remember = () => { if (RM === runtime && RM.requestEpoch === requestEpoch) { acceptTask(); rememberTyped(RM.typedPrompts, text) } }
  if (plan.action === 'local') {
    rec.local = plan
    if (plan.reason !== 'server_hold') { sub.start = remember; return sub }
    rec.local.choice = { ...holdBefore.choice }
    rec.local.lease = R.routeHold
  }
  const key = await readKey(iqAccess($))
  if (typeof key !== 'string' || key.trim() === '') {
    rec.local = { action: 'local', phase: 'error', reason: 'error', source: 'none', counted: true, error: 'no_key' }
    sub.start = remember
    return sub
  }
  rec.keyFingerprint = await fingerprintKey(key)
  try { rtNoteKey(rec.keyFingerprint) } catch (_) { /* noting the key never stops a route */ }

  rec.result = null
  let finish
  rec.job = new Promise((resolve) => {
    finish = resolve
  })
  const rows = RM.typedPrompts.slice()
  const startRoute = (immediate = false) => {
    if (RM !== runtime || RM.requestEpoch !== requestEpoch) { finish(); return }
    const launch = () => {
      void rtEstimateJob($, rec, text, key.trim(), rows, runtime, requestEpoch).then(
        (c) => {
          rec.result = c
          if (rec.decided && typeof c.doneMs === 'number') rec.lateMs = Math.max(0, c.doneMs - rec.submitMs)
          finish()
        }, () => finish(),
      )
    }

    if (immediate) launch()
    else $.clock.after(0, launch)
  }
  sub.start = () => {
    if (RM !== runtime || RM.requestEpoch !== requestEpoch) { finish(); return }
    acceptTask()
    rememberTyped(RM.typedPrompts, text, [key])
    if (rec.local?.reason === 'server_hold') rec.startRoute = startRoute
    else startRoute()
  }
  return sub
}



function rtTypedOverTurn(e) {
  if (!rtLive() || e.agentId != null || e.turnId === undefined || !rtIsHuman(e)) return
  const status = statusOf(R, RM.nowMs)
  if (status === 'on' || status.startsWith('paused_')) rememberTyped(RM.typedPrompts, e.text)
}


function rtDropped(sub) {
  if (RM !== sub.runtime || R !== sub.router) return
  if (sub.rec.local?.reason === 'server_hold' && sub.holdBefore && R.routeHold?.untilMs === sub.holdBefore.untilMs) R.routeHold.remaining += 1
  if (RM.pending === sub.rec) RM.pending = null
  if (sub.rec.counted) R.counters.prompts -= 1
  if (!sub.skipped) R.seq -= 1
  if (R.current === sub.rec) R.current = sub.prev
  RM.droppedPrompt = true
  forgetRecord(R, sub.rec)
}


async function rtFetch($, req, deadlineMs, runtime, requestEpoch) {
  if (await rtFastMode(fastAccess($)) || deadlineMs <= await $.clock.now() || !R.armed || await trafficOff(iqAccess($)) || RM !== runtime || RM.requestEpoch !== requestEpoch) return null
  if (LIMIT_AWARE_ENABLED) {
    const facts = await refreshLimits($)
    if (!R.armed || RM !== runtime || RM.requestEpoch !== requestEpoch) return null
    if (noUsage(await $.clock.now())) return null
    const body = JSON.parse(req.init.body)
    if (body.routing) {
      body.routing.limits = limitsBlock(facts)
      if (body.routing.turn_kind === 'main') body.routing.cache_ttl_seconds = routeCacheTtlSeconds(R.cacheRestart ? null : R.last, R)
      req.init.body = JSON.stringify(body)
    }
  }
  const callMs = await $.clock.now()
  return routeFetch({ fetch: async (url, init) => {
    State.refreshUsageReporting(await readUsageReporting(iqAccess($)))
    if (await rtFastMode(fastAccess($)) || deadlineMs <= await $.clock.now() || await trafficOff(iqAccess($)) || !R.armed || RM !== runtime || RM.requestEpoch !== requestEpoch) return null
    consumeRouteReset(R, req)
    State.noteRouteCall(M.sessionId, callMs)
    applyDataFeaturesPreference(req, State.getSetting('usageReporting'))
    return $.http.fetch(url, init)
  }, later: (ms, fn) => $.clock.after(ms, fn), now: () => $.clock.now() }, req, deadlineMs)

}


async function rtEstimateJob($, rec, text, key, rows, runtime, requestEpoch) {
  try {
    if (!R.armed || await trafficOff(iqAccess($)) || RM !== runtime || RM.requestEpoch !== requestEpoch) return { kind: 'error', code: 'traffic_disabled', latencyMs: 0, doneMs: RM.nowMs }
    try { if (runtime.seedJob) await rtRace($, runtime.seedJob, Math.min(300, Math.max(0, rec.deadlineMs - await $.clock.now()))) } catch (_) {}


    if (runtime.planProbe) {
      try { await rtRace($, runtime.planProbe.job, Math.max(0, rec.deadlineMs - await $.clock.now())) } catch (_) {}
      if (!R.armed || RM !== runtime || RM.requestEpoch !== requestEpoch) return { kind: 'error', code: 'traffic_disabled', latencyMs: 0, doneMs: RM.nowMs }
    }
    if (R.pause && R.pause.kind === 'plan' && R.pause.posted !== true) return { kind: 'plan_required', code: 'plan_required', local: true, latencyMs: 0, doneMs: await $.clock.now() }
    const named = await rtNamedHint($, text)
    if (rec.explicitEffort != null) { named.effort = rec.explicitEffort; named.effortExplicit = true }
    rec.effortHint = named
    rec.observedHint = sameModel(R.named?.model, named.model) && EFFORTS.includes(R.named?.effort)
    if (rec.named) rec.named.modelExplicit = named.modelExplicit
    if (!rec.named && named.effortExplicit === true) rec.explicitEffort = named.effort
    const observed = await safe($.session.usage())
    const limits = LIMIT_AWARE_ENABLED ? await refreshLimits($) : null
    if (limits?.blocked) return { kind: 'local_no_usage', doneMs: RM.nowMs, latencyMs: 0 }
    const seen = observed && observed.context && observed.context.tokens
    const contextFacts = routeContextFacts(R, seen)
    let context = contextFacts.context_tokens

    if (context === null && Number.isSafeInteger(RM.resumeFacts?.context_tokens)) context = RM.resumeFacts.context_tokens
    if (context === null) context = windowEstimate(await safe($.session.usage({ breakdown: 'summary' }))) || null
    try { rtTaskContext(context) } catch (_) {}
    const now = await $.clock.now()
    R.ttlMs = cacheTtlMs({ ...RM.ttl, onSubscription: limits?.billing_mode === 'subscription' || onSubscription(observed && observed.rateLimits, now) })
    R.ttlKnown = ttlIsKnown(RM.ttl, observed && observed.rateLimits)
    if (LIMIT_AWARE_ENABLED && ['api', 'extra_usage', 'cloud_credits'].includes(turnBillingMode(limits, named.model))) { R.ttlMs = 300000; R.ttlKnown = true }
    if (R.observedCacheTtlMs !== null) { R.ttlMs = R.observedCacheTtlMs; R.ttlKnown = true }

    let outcome = null
    if (typeof rtOutcomeFacts === 'function') { try { outcome = rtOutcomeFacts(runtime, rec, now) } catch (_) {} }
    const built = buildRouteBody(Array.isArray(rows) ? rows : [], text, [key], {
      chosen: { model: named.model, effort: named.effort ?? null },
      last_served: R.last ? { model: R.last.model, effort: R.last.effort } : null,
      seconds_since_last_call: routeCacheAgeSeconds(R.last, now),
      context_tokens: context, cached_prefix_tokens: contextFacts.cached_prefix_tokens,
      cache_ttl_seconds: routeCacheTtlSeconds(R.cacheRestart ? null : R.last, R), turn_kind: 'main',
      ...(LIMIT_AWARE_ENABLED ? { limits, allow_fable: limits.allow_fable } : {}),
      ...(outcome ? outcome.facts : {}),
    })
    rec.sent = built.sent
    if (outcome && typeof rtOutcomeBuilt === 'function') rtOutcomeBuilt(runtime, outcome, built.body)
    const { base, dev } = destinationFrom(await safe($.settings.read({ source: 'user' })))
    if (base === null) return { kind: 'error', code: 'bad_base', latencyMs: 0, doneMs: RM.nowMs }
    if (LIMIT_AWARE_ENABLED) {
      const sendLimits = await refreshLimits($)
      if (sendLimits.blocked) return { kind: 'local_no_usage', doneMs: RM.nowMs, latencyMs: 0 }
      built.body.routing.limits = limitsBlock(sendLimits)
    }
    let taskFacts
    if (typeof TASK_FACTS_ENABLED !== 'undefined' && TASK_FACTS_ENABLED) {
      try {
        if (runtime.task && !Object.hasOwn(runtime.task, 'issuedLevel10')) {

          const work = runtime.taskWork || {}
          const pendingWork = work.turns > 0 || work.steps > 0 || work.edits > 0 || work.agents > 0 || work.out > 0 || work.f2 > 0 || work.f3 > 0
          runtime.task.issuedLevel10 = pendingWork || runtime.task.origin === 'none' ? null : runtime.task.level10
          runtime.task.issuedStreak = pendingWork ? 0 : runtime.task.streak
        }
        const idleAt = Math.max(R.last?.endMs ?? runtime.lastTaskMs ?? 0, runtime.task?.issued || 0)
        taskFacts = TaskState.requestFacts(runtime.task, runtime.taskWork, {
          idleS: idleAt ? (now - idleAt) / 1000 : 0, undo: runtime.taskUndos || 0,
          prompts: rec.taskPriorPrompts ?? Math.max(0, (runtime.prompts || 0) - 1),
        })
      } catch (_) {}
    }
    const req = estimateRequest({ base, key, body: built.body, named, version: RT_VERSION, dev, taskFacts })
    if (req === null) return { kind: 'error', code: 'bad_base', latencyMs: 0, doneMs: RM.nowMs }
    const t0 = await $.clock.now()
    rec.transportStartedMs = t0
    const transport = await rtFetch($, req, rec.deadlineMs, runtime, requestEpoch)
    rec.latencyMs = transport?.latencyMs ?? Math.max(0, (await $.clock.now()) - t0)
    if (transport?.error) throw transport.error
    let res = transport?.response ?? null
    if (RM !== runtime || RM.requestEpoch !== requestEpoch) return { kind: 'error', code: 'traffic_disabled', latencyMs: 0, doneMs: runtime.nowMs }
    if (LIMIT_AWARE_ENABLED && noUsage(await $.clock.now())) return { kind: 'local_no_usage', doneMs: RM.nowMs, latencyMs: 0 }
    if (res === null) return { kind: 'timeout', code: 'timeout', latencyMs: Math.max(0, (await $.clock.now()) - t0), doneMs: await $.clock.now() }
    let t1 = await $.clock.now()
    let c = classifyResponse(res)


    if (c.kind === 'contract_unsupported' && typeof Wire === 'object' && Wire !== null && typeof Wire.downgradeRouteRequest === 'function' && Wire.downgradeRouteRequest(req)) {
      if (runtime.outcomes) runtime.outcomes.setV2Only()
      const again = await rtFetch($, req, rec.deadlineMs, runtime, requestEpoch)
      if (again?.error) throw again.error
      res = again?.response ?? null
      if (RM !== runtime || RM.requestEpoch !== requestEpoch) return { kind: 'error', code: 'traffic_disabled', latencyMs: 0, doneMs: runtime.nowMs }
      if (res === null) return { kind: 'timeout', code: 'timeout', latencyMs: Math.max(0, (await $.clock.now()) - t0), doneMs: await $.clock.now() }
      t1 = await $.clock.now()
      c = classifyResponse(res)
    }
    if (typeof rtOutcomeAfter === 'function') { try { rtOutcomeAfter(runtime, rec, req, res, c, outcome) } catch (_) {} }
    if (LIMIT_AWARE_ENABLED && c.kind === 'no_usage') noteNoUsage(t1)
    noteRoutingUsage(R, c.usage, t1)
    if ((SAVINGS_MODES_ENABLED || USAGE_REPORTS_ENABLED) && c.kind === 'ok' && c.usage) {
      const routePlan = parseRoutingPlan(res.text)

      const plan = { ...(R.plan || {}), ...(routePlan || c.usage), tier: routePlan?.tier ?? R.plan?.tier ?? null }
      usageEntitlement(key.trim(), !isFreePlan(plan))
      if (SAVINGS_MODES_ENABLED && !usageIdentity.paid) { c.kind = 'plan_required'; c.code = 'plan_required'; usageSession.invalidateReporting() }
    }
    if (c.kind === 'plan_required' || c.kind === 'auth_required') {
      if (c.kind === 'plan_required') usageEntitlement(key.trim(), false)
      else usageIdentity = null
      usageSession.invalidateReporting()
    }
    rec.replySequence = noteRoutingReply(R, c.kind, c.kind === 'ok' && validateAnswer(c.parsed?.block, named).ok)
    rec.decisionMs = t1
    c.latencyMs = Math.max(0, t1 - t0)
    c.doneMs = t1
    if (c.kind === 'rate_limited') {
      R.backoffUntil = t1 + BACKOFF_MS
      R.backoffNoted = false
    }
    return c
  } catch (err) {
    await rtNoteError($, 'estimate', new Error('network'), { count: false })
    return { kind: 'error', code: 'network', latencyMs: rec.latencyMs ?? 0, doneMs: await $.clock.now() }
  }
}








function rtOutcomesEnabled() {
  return typeof UsageFlags === 'object' && UsageFlags !== null && UsageFlags.OUTCOMES_ENABLED === true &&
    typeof Wire === 'object' && Wire !== null && typeof Wire.outcomesRequest === 'function' &&
    typeof Wire.classifyOutcomesResponse === 'function' && typeof Wire.downgradeRouteRequest === 'function'
}


function rtOutcomeBuffer(runtime) {
  if (!runtime) return null
  if (!runtime.outcomes) runtime.outcomes = newOutcomeBuffer()
  return runtime.outcomes
}



function rtOutcomesOn(runtime) {
  if (!rtOutcomesEnabled()) return false
  const buffer = rtOutcomeBuffer(runtime)
  if (!buffer || !buffer.ready) return false
  if (State.getSetting('usageReporting') !== 'on' || State.getSetting('authBlocked') === true) return false
  const policy = typeof State.getDataPolicy === 'function' ? State.getDataPolicy() : null
  return !(policy && policy.outcomes === false)
}

const rtRecRef = (rec) => (rec && typeof rec.decisionRef === 'string' ? rec.decisionRef : null)


function rtOutcomeStamp(router, meter, begun) {
  try {
    if (!rtOutcomesEnabled() || !(begun.rec || router.armed === true)) return {}
    return { oc: { share: State.getSetting('usageReporting') === 'on' && State.getSetting('authBlocked') !== true,
      billing: billingOf(State.getSetting('planType'), meter.usage && meter.usage.rateLimits) } }
  } catch (_) { return {} }
}



function rtOutcomeFacts(runtime, rec, nowMs) {
  if (RM !== runtime || !rtOutcomesOn(runtime)) return null
  const buffer = runtime.outcomes
  if (!buffer.wantV3) return null
  buffer.bindKey(rec.keyFingerprint, nowMs)
  buffer.collect(T, getCostCalls(T), { nowMs, refOf: rtRecRef, billing: billingOf(State.getSetting('planType'), M.usage && M.usage.rateLimits) })



  const batch = buffer.sawRef === true ? buffer.batches(nowMs, 1)[0] : undefined
  return batch ? { facts: { contract_version: 3, last_outcome: batch.last_outcome }, ids: batch.ids } : { facts: { contract_version: 3 }, ids: [] }
}


function rtOutcomeBuilt(runtime, outcome, body) {
  try {
    const entries = body && body.routing && body.routing.last_outcome && body.routing.last_outcome.entries
    if (runtime.outcomes && outcome && outcome.ids.length > 0 && !(Array.isArray(entries) && entries.length > 0)) runtime.outcomes.settle(outcome.ids)
  } catch (_) { /* nothing */ }
}


function rtCarriesOutcome(req) {
  try { return JSON.parse(req.init.body).routing.last_outcome.entries.length > 0 } catch (_) { return false }
}



function rtOutcomeAfter(runtime, rec, req, res, c, outcome) {
  const buffer = runtime.outcomes
  if (!buffer || !outcome || !res || !c) return
  const carried = outcome.ids.length > 0 && rtCarriesOutcome(req)
  if (res.status >= 200 && res.status < 300) {
    if (carried) buffer.settle(outcome.ids)
    const reply = c.parsed
    if (reply && reply.last_outcome_ack) buffer.noteAck(reply.last_outcome_ack)
    if (reply && typeof reply.decision_ref === 'string' && reply.decision_ref !== '') { buffer.noteRef(reply.decision_ref); rec.decisionRef = reply.decision_ref }
  } else if (c.kind === 'plan_required') buffer.clear()
  else if (carried && c.kind === 'http' && /^http_4\d\d$/.test(c.code)) buffer.settle(outcome.ids)
}





function rtOutcomeFlushStart($, e) {
  const runtime = RM
  if (!rtOutcomesOn(runtime) || runtime.outcomes.sawRef !== true || e.reason === 'logout') return null
  const buffer = runtime.outcomes
  const nowMs = Math.max(M.nowMs, RM.nowMs)
  if (!(nowMs > 0)) return null
  buffer.collect(T, getCostCalls(T), { nowMs, refOf: rtRecRef, billing: billingOf(State.getSetting('planType'), M.usage && M.usage.rateLimits) })
  const batches = buffer.batches(nowMs, 3)
  return batches.length > 0 ? rtRace($, rtOutcomeSend($, runtime, batches), OUTCOME_FLUSH_MS) : null
}


async function rtOutcomeSend($, runtime, batches) {
  try {
    const buffer = runtime.outcomes
    const key = await readKey(iqAccess($))
    if (typeof key !== 'string' || key.trim() === '' || await trafficOff(iqAccess($))) return
    if (!buffer.bindKey(await fingerprintKey(key), runtime.nowMs)) return
    const { base, dev } = destinationFrom(await safe($.settings.read({ source: 'user' })))
    await Promise.allSettled(batches.map(async (batch) => {
      const req = Wire.outcomesRequest({ base, key: key.trim(), version: RT_VERSION, dev, lastOutcome: batch.last_outcome })
      if (req === null) { buffer.settle(batch.ids); return }

      if (State.getSetting('usageReporting') !== 'on') return
      applyDataFeaturesPreference(req, State.getSetting('usageReporting'))
      const res = await $.http.fetch(req.url, req.init)
      if (Wire.classifyOutcomesResponse(res).kind === 'ok') buffer.settle(batch.ids)
    }))
  } catch (_) { /* best effort: the daily totals cover what a missed flush loses */ }
}






async function rtNoticeSeen($) {

  const tag = typeof State.getKeyTag === 'function' ? State.getKeyTag() : null
  if (RM.noticeSeen && (RM.noticeSeen.key ?? null) === tag) return RM.noticeSeen
  let seen = parseSeen(undefined, tag)
  try {
    if (RM.home) {
      const path = pathIn(RM.home, RT_DIR, 'notices.json')
      if (await $.fs.exists(path)) seen = parseSeen(await $.fs.read(path), tag)
    }
  } catch (_) { /* unreadable reads as told nothing */ }
  RM.noticeSeen = seen
  return seen
}

async function rtNoticeSave($) {
  try {
    if (RM.home && RM.noticeSeen) await $.fs.write(pathIn(RM.home, RT_DIR, 'notices.json'), seenText(RM.noticeSeen))
  } catch (_) { /* told again next session */ }
}

async function rtNoticeProactive($) {
  try {
    if (!NOTICE_AT_PROMPT || !M.interactive || typeof State.getDataPolicy !== 'function') return
    const notices = noticesFor(State.getDataPolicy())
    if (notices.length === 0) return
    const seen = await rtNoticeSeen($)
    const fresh = unseen(notices, seen)
    if (fresh.length === 0) return
    RM.noticeSeen = markSeen(seen, fresh)
    for (const notice of fresh) say($, notice.text)
    await rtNoticeSave($)
  } catch (_) { /* a notice never holds a prompt */ }
}


async function rtNoticeLines($) {
  try {
    if (typeof State.getDataPolicy !== 'function') return []
    const notices = noticesFor(State.getDataPolicy())
    if (notices.length === 0) return []
    const seen = await rtNoticeSeen($)
    if (unseen(notices, seen).length > 0) { RM.noticeSeen = markSeen(seen, notices); await rtNoticeSave($) }
    return notices.map((notice) => notice.text)
  } catch (_) { return [] }
}



async function rtSharingRefusedLine($) {
  try {
    if (R.failureNotices.has('sharing_required')) return
    R.failureNotices.add('sharing_required')
    say($, SHARING_REFUSED_TEXT)
    const told = typeof State.getDataPolicy === 'function' ? noticesFor(State.getDataPolicy()).filter((notice) => notice.id === 'sharing') : []
    if (told.length > 0) { RM.noticeSeen = markSeen(await rtNoticeSeen($), told); await rtNoticeSave($) }
  } catch (_) { /* nothing */ }
}

function rtTurnStart(e) {
  if (e.agentId) return
  if (RM.droppedPrompt && !RM.pending) { RM.droppedPrompt = false; return }
  try { if (R.armed) RM.taskTurns.set(e.turnId, { work: TaskState.newWork(), edits: new Set(), router: R, runtime: RM, sid: RM.loadedSid, active: true }) } catch (_) {}
  RM.droppedPrompt = false
  let rec = RM.pending
  const handoff = RM.handoffPick
  RM.handoffPick = null
  if (!rec) {
    if (!rtLive() || RM.byTurn.has(e.turnId)) return

    rec = newRecord(R, { nowMs: RM.nowMs, sessionModel: R.named?.model })
    rec.carry = handoff || (carryEligible(e) ? carryPick(R, e) : null)
    rec.local = { action: 'local', phase: 'kept', reason: 'trivial_turn', source: 'local', counted: false }
    R.current = rec
  }
  if (rec.local?.reason === 'trivial_turn' && rec.carry === undefined && carryEligible(e)) rec.carry = carryPick(R, e)
  RM.pending = null
  rec.turnId = e.turnId
  RM.byTurn.set(e.turnId, rec)
  if (RM.byTurn.size > 64) RM.byTurn.delete(RM.byTurn.keys().next().value)
}




const rtLive = () => !RM.fastMode?.blocked && RM.ready && R.armed && !R.errorsOff && !R.stopped && !R.killed


async function rtStepBegin($, e) {
  const out = { e2: e, startMs: null, rec: null, changed: false, namedOriginal: { model: e.model, effort: e.effort } }
  if (!RM.ready) return out
  const main = e.agentId === undefined || e.agentId === null
  if (!main) return out
  if (R.armed && await rtFastMode(fastAccess($))) {
    const rec = RM.byTurn.get(e.turnId)
    if (rec) settleKept(R, rec, 'fast_mode')
    out.e2 = e
    out.fastMode = true
    out.startMs = await $.clock.now()
    return out
  }
  const rec = RM.byTurn.get(e.turnId) || null

  if ((!rec || !rec.decided) && RM.explicitEffort != null && RM.explicitEffort !== e.effort) {
    if (rec?.effortHint?.effort === RM.explicitEffort) rec.effortHint = { ...rec.effortHint, effortExplicit: false }
    RM.explicitEffort = null
  }
  if (!rec && !rtLive()) {



    RM.unseenHistory = true
    out.startMs = await $.clock.now()
    return out
  }
  out.rec = rec
  await rtKillCheck($)
  if (rec !== null && !rec.decided) {
    if (!rec.effortHint) rec.effortHint = await rtNamedHint($)
    rec.explicitEffort = rec.effortHint?.effortExplicit || RM.explicitEffort != null ? e.effort ?? null : null
    rec.named = { model: e.model, effort: e.effort === undefined ? null : e.effort, effortExplicit: rec.explicitEffort != null, modelExplicit: rec.effortHint?.modelExplicit !== false }
    try {
      const saved = RM.restoredProvenance
      if (saved) {
        if (sameModel(saved.model, e.model)) RM.explicitModel = saved.explicitModel
        if (sameModel(saved.model, e.model) && saved.effort === e.effort) RM.explicitEffort = saved.explicitEffort
        else if (RM.bound) RM.bound.effort = null
        if (!sameModel(saved.model, e.model) && RM.bound) RM.bound.model = null
        RM.restoredProvenance = null
        rec.explicitEffort = RM.explicitEffort != null ? e.effort ?? null : rec.explicitEffort
        rec.named.effortExplicit = rec.explicitEffort != null
      }
      rec.namedChanged = RM.restoreObservedPending === true && rec.observedHint === true && rec.effortHint?.effortExplicit !== true && rec.effortHint?.effort != null && rec.effortHint.effort !== e.effort
    } catch (_) {}
    RM.restoreObservedPending = false
    R.named = rec.named
    await rtDecide($, rec)
    rec.pickEpochs ||= { model: RM.modelEpoch || 0, effort: RM.effortEpoch || 0 }
  }
  out.startMs = await $.clock.now()
  if (LIMIT_AWARE_ENABLED) {
    const facts = currentLimits(out.startMs)
    out.billingMode = turnBillingMode(facts, e.model)
    if (rec?.pricedAs) out.billingMode = { api: 'api', credits: 'extra_usage', plan: 'subscription' }[rec.pricedAs]
    out.limitAllExhausted = facts.all_exhausted
    if (out.billingMode === 'extra_usage' && facts.credit_billed_families.includes(modelFamily(e.model))) out.creditBilledFamily = modelFamily(e.model)
  }
  RM.nowMs = out.startMs

  await rtKillCheck($)

  if (rec?.carry) {
    const fingerprint = await fingerprintKey(await readKey(iqAccess($)))
    out.carryFingerprint = fingerprint
    RM.nowMs = await $.clock.now()
    let reason = carryReason(R, rec.carry, RM.nowMs, fingerprint)
    try { if (!reason && belowNamed(rec.carry.choice, out.namedOriginal) && carryBelowTask(rec.carry, rtTaskTier())) reason = 'carry_below_task' } catch (_) {}
    if (reason) {
      rec.named = { ...out.namedOriginal }
      settleKept(R, rec, reason)
    }
  }
  if (rec !== null && rec.decided) out.e2 = rtApply(e, rec)
  out.changed = out.e2 !== e
  if (rec?.reason === 'carried_forward' && rtLive() && statusOf(R, out.startMs) === 'on') {
    rec.choice = { model: out.e2.model, effort: out.e2.effort ?? null }
    rec.chosen = { model: out.e2.model, effort: effortLabel(out.e2.effort) }
  }
  if (!R.routingRefused && rec?.reason !== 'carried_forward' && !rec?.userOverride && !rec?.escalated && rec?.phase === 'applied' && rtLive() && statusOf(R, out.startMs) === 'on') {
    R.lastAppliedPick = { choice: { model: out.e2.model, effort: out.e2.effort ?? null },
      tier: rec.tier, named: { ...rec.named }, epochs: { model: RM.modelEpoch || 0, effort: RM.effortEpoch || 0 }, pricedAs: rec.pricedAs,
      keyFingerprint: rec.keyFingerprint, decisionMs: rec.decisionMs }
  }
  return out
}



function rtApply(e, rec) {
  if (rec.escalated) return e
  if (e.agentId != null || rec.phase !== 'applied' || !rec.named || ((RM.modelEpoch || 0) <= (rec.pickEpochs?.model || 0) && e.model !== (rec.requestModel || rec.named.model))) return e
  if (!rtLive() || R.routingRefused || statusOf(R, RM.nowMs) !== 'on') {
    if ((rec.sentSteps || rec.steps) === 0) settleKept(R, rec, 'routing_unavailable')
    return e
  }
  const named = { model: e.model, effort: e.effort ?? null }
  let choice = rec.reason === 'carried_forward' ? { ...rec.choice } : applicableChoice(rec.choice, named, rec.explicitEffort)
  const automatic = { ...choice }
  if ((RM.modelEpoch || 0) > (rec.pickEpochs?.model || 0)) choice = { ...choice, model: e.model }
  if ((RM.effortEpoch || 0) > (rec.pickEpochs?.effort || 0)) choice = { ...choice, effort: RM.carryEffort ?? e.effort ?? null }
  if (!sameChoice(automatic, choice)) rec.userOverride = true
  if (rec.userOverride) {
    try { rtTaskUndo(); if (belowNamed(rec.choice, named)) RM.bound = { ...named } } catch (_) {}
    settleUserChoice(R, rec, named)
    return e
  }
  return applyChoice(e, choice)
}


async function rtDecide($, rec) {
  const t0 = await $.clock.now()
  let t1 = t0
  if (rtLive() && rec.local?.reason === 'server_hold' && (R.routeHold !== rec.local.lease || t0 >= rec.local.lease.untilMs || !sameChoice(rec.local.choice, rec.named))) {
    clearRouteHold(R)
    rec.local = null
    rec.counted = true
    R.counters.prompts += 1
    if (rec.startRoute) rec.startRoute(true)
  }
  if (!rtLive()) {
    if (rec.carry) settleKept(R, rec, 'carry_unauthorized')
    else settleNone(R, rec, 'off', 'off')
  } else if (rec.local) {
    const p = rec.local
    const pick = rec.carry
    const fingerprint = pick ? await fingerprintKey(await readKey(iqAccess($))) : null
    const unauthorized = pick ? carryReason(R, pick, t0, fingerprint) : null
    const validCarry = pick && !unauthorized && sameModel(rec.named.model, pick.named.model) && validateAnswer({
      v: 2, ...pick.choice, stay: false, reason_code: 'carried_forward' }, rec.named).ok
    const carryOn = validCarry && p.reason === 'trivial_turn' && statusOf(R, t0) === 'on' && !(R.backoffUntil > t0) && (!R.lastError || R.lastError === 'decisions.write')

    const downgrade = carryOn && belowNamed(pick.choice, rec.named) && (typeof rtTaskTier !== 'function' || carryBelowTask(pick, rtTaskTier()))
    if (carryOn && !downgrade) {
      rec.requestModel = rec.named.model
      settleCarried(R, rec, pick)
    } else if (p.phase === 'kept') {
      if (downgrade) rec.carry = null
      settleKept(R, rec, unauthorized || (downgrade ? 'carry_below_task' : p.reason))
    } else if (p.phase === 'paused') settleNone(R, rec, 'paused', p.reason)
    else if (p.error === 'no_key') settleNone(R, rec, 'error', 'error', 'no_key')
    else settleNone(R, rec, 'error', 'backoff', 'http_429')
  } else {
    if (rec.result === null && rec.deadlineMs > t0) await rtRace($, rec.job, rec.deadlineMs - t0)
    t1 = await $.clock.now()
    rec.waitMs = Math.max(0, t1 - t0)
    const c = rec.result
    rec.latencyMs = typeof c?.latencyMs === 'number' ? c.latencyMs : Math.max(0, t1 - (rec.transportStartedMs ?? rec.submitMs))
    if (LIMIT_AWARE_ENABLED && c?.kind === 'local_no_usage') {
      if (rec.counted) { rec.counted = false; R.counters.prompts -= 1 }
      if (skippedNoUsage(t1)) say($, noUsageLine(R.limitFacts.next_reset))
      settleNone(R, rec, 'paused', 'no_usage')
    } else if (c === null || c.kind === 'timeout') {
      settleNone(R, rec, 'timeout', 'timeout', 'timeout')
      R.iqFails += 1
      await rtNoteError($, 'iq', new Error('timeout'), { count: false })
    } else if (c.kind === 'ok') {
      rec.latencyMs = c.latencyMs
      rec.iqRequestId = c.parsed.request_id
      let d = decide(R, { nowMs: t1, named: rec.named, est: c.parsed, explicitEffort: rec.explicitEffort })
      let guarded = false

      const serverTask = c.parsed.task?.enforced === true ? c.parsed.task : null

      const blindHistory = serverTask?.enforced !== true && historyUnavailable(RM.unseenHistory, rec.sent) &&
        (!RM.taskEvidence || RM.task?.level10 >= 60 && (rec.taskSigma ?? 0) < 0.5)
      try {
        const task = RM.task
        const score = { simple: 2.5, medium: 5.5, complex: 8.5 }[c.parsed.tier] ?? 5.5
        if (task) {
          const effective = TaskState.effScore(score, task.level10, rec.taskSigma ?? 0)
          const localKeep = effective + TaskState.margin(task.risk || 0, rec.taskSigma ?? 0, rec.taskRiskWords) >= 7 &&
            (serverTask ? serverTask.enforced !== true : c.parsed.block?.task?.enforced !== true)
          if (d.phase === 'applied' && belowNamed(d.choice, rec.named)) {
            const reason = rec.namedChanged ? 'named_changed' : rtBoundRejects(d.choice) ? 'your_choice' :
              localKeep ? 'task_continuation' : blindHistory ? 'history_unavailable' : null
            if (reason) { d = keepNamed(d, rec.named, reason); guarded = true }
          }
          RM.taskEpoch = (RM.taskEpoch || 0) + 1
          if (serverTask) {
            task.level10 = serverTask.level10
            task.streak = serverTask.streak
            task.origin = 'live'
            RM.taskEvidence = true
          } else task.level10 = Math.max(task.level10, score * 10)


          task.issuedLevel10 = c.parsed.task?.level10 ?? task.level10
          task.issuedStreak = c.parsed.task?.streak ?? task.streak
          task.issued = Math.max(0, Math.floor(t1))
          RM.taskWork = TaskState.newWork()
          RM.taskEdits = new Set()
          RM.taskUndos = 0
          rec.task = { basis: serverTask?.basis || (d.reason === 'history_unavailable' ? 'none' : localKeep ? 'task' : 'prompt'), level10: Math.round(task.level10), origin: task.origin }
          R.task = task
          if (d.phase === 'applied' && belowNamed(d.choice, rec.named)) { RM.downgradeAt = RM.prompts; RM.lighterPick = { ...d.choice } }
        }
      } catch (_) {}

      const blind = !guarded && d.phase === 'applied' && blindHistory && belowNamed(d.choice, rec.named)
      if (blind) { d = keepNamed(d, rec.named, 'history_unavailable'); guarded = true }
      settleDecision(R, rec, d)
      if (d.error === null && !guarded) installRouteHold(R, c.parsed, t1, d.choice)
      if (LIMIT_AWARE_ENABLED && d.error === null && ['plan', 'credits', 'api'].includes(c.parsed.block?.priced_as)) rec.pricedAs = c.parsed.block.priced_as
      if (d.error !== null) {
        R.iqFails += 1
        await rtNoteError($, 'iq', new Error(d.error), { count: false })
      } else R.iqFails = 0
    } else if (c.kind === 'rate_limited') {
      rec.latencyMs = c.latencyMs
      settleNone(R, rec, 'error', 'error', 'http_429')
      await rtNoteError($, 'iq', new Error('http_429'), { count: false })
    } else if (c.kind === 'plan_required' && c.local === true) {


      rec.latencyMs = 0
      settleNone(R, rec, 'paused', 'paused')
    } else if (c.kind === 'sharing_required') {


      rec.latencyMs = typeof c.latencyMs === 'number' ? c.latencyMs : null
      settleNone(R, rec, 'error', 'error', 'sharing_required')
    } else if (['plan_required', 'allowance', 'free_quota', 'free_daily', 'auth_required', ...(LIMIT_AWARE_ENABLED ? ['no_usage'] : [])].includes(c.kind)) {

      rec.latencyMs = typeof c.latencyMs === 'number' ? c.latencyMs : null
      settlePause(R, rec, c.kind === 'plan_required' ? 'plan' : c.kind === 'auth_required' ? 'auth' : c.kind, t1)
      await persistPlanRestriction(c.kind, iqAccess($), State)
      await rtNoteError($, 'iq', new Error(c.code), { count: false })
    } else {
      rec.latencyMs = typeof c.latencyMs === 'number' ? c.latencyMs : null
      settleNone(R, rec, 'error', 'error', c.code)
      R.iqFails += 1
      await rtNoteError($, 'iq', new Error(c.code), { count: false })
    }
  }
  if (R.iqFails >= MAX_IQ_FAILS && !R.errorsOff) {
    R.errorsOff = true
    say($, TEXT.quiet)
  }
  rtLineFor($, rec, t1)
  $.ui.invalidate('ui.render')
}


function rtLineFor($, rec, nowMs) {
  if (!['timeout', 'error', 'paused'].includes(rec.phase)) return
  if (rec.error === 'sharing_required') { void rtSharingRefusedLine($); return }


  if (rec.reason === 'backoff' || rec.error === 'http_429') {
    if (R.backoffNoted) return
    R.backoffNoted = true
    say($, lineFor(rec, nowMs, R))
    return
  }
  if (LIMIT_AWARE_ENABLED && rec.reason === 'no_usage') {
    if (rec.error === 'no_usage_left' && !R.failureNotices.has(rec.error)) {
      R.failureNotices.add(rec.error)
      say($, lineFor(rec, nowMs, R))
    }
    return
  }
  if (rec.phase === 'paused') {
    if (!rec.error && R.pauseNoted) return
    R.pauseNoted = true
  }
  const code = rec.error || (R.pause && R.pause.kind) || rec.phase
  if (['plan_required', 'allowance_exceeded', 'free_quota_exhausted', 'free_global_daily_quota_exhausted'].includes(code)) {
    if (R.failureNotices.has('routing_restriction')) return
    R.failureNotices.add('routing_restriction')
  }
  if (R.failureNotices.has(code)) return
  R.failureNotices.add(code)
  const line = lineFor(rec, nowMs, R)
  if (line !== null) say($, line)
}


function rtRace($, promise, ms) {


  if (!(ms > 0)) return Promise.resolve()
  return new Promise((resolve) => {
    let timer = null, finished = false
    const done = () => {
      if (finished) return
      finished = true
      try { timer?.cancel() } catch (_) {}
      resolve()
    }
    promise.then(done, done)
    try { timer = $.clock.after(ms, done); if (finished) timer?.cancel() } catch (_) { done() }
  })
}

async function rtStepEnd($, e2, result, begun) {
  if (begun.startMs === null || e2.agentId) return
  const u = result && result.usage && typeof result.usage === 'object' ? result.usage : null
  if (u?.speed === 'fast' || u?.speed === 'standard') {
    M.lastMainReply = { speed: u.speed, model: u.model || e2.model, ms: RM.nowMs }
    rtUpdateFastMode(fastAccess($))
  }
  if (u === null) return
  const nowMs = await $.clock.now()
  RM.nowMs = nowMs
  await rtCacheStartLoad($)
  const prev = R.last
  const started = R.cacheStart
  const sessionModel = await safe($.session.model())

  const observed = await safe($.session.usage())
  const rateLimits = observed && observed.rateLimits
  const settings = await rtReadTtl($)
  const derivedMs = latestCacheWriteTtlMs(u, e2.model) ?? R.observedCacheTtlMs ?? (ttlIsKnown(settings, rateLimits) ? cacheTtlMs({ ...settings, onSubscription: onSubscription(rateLimits, nowMs) }) : null)
  const cachePrev = R.cacheModels && R.cacheModels[canonicalModel(e2.model)]
  const ttlMs = latestCacheWriteTtlMs(u, e2.model) ?? writeTtlMs({ derivedMs, usage: u, prev: cachePrev ? cachePrev.last : prev, model: e2.model })
  noteMainStep(R, { model: e2.model, effort: e2.effort, startMs: begun.startMs, endMs: nowMs, usage: u, routed: begun.changed === true && !begun.rec?.userOverride, sessionModel, ttlMs, advisorCalls: advisorCallsIn(result) })
  RM.turnSteps.set(e2.turnId, (RM.turnSteps.get(e2.turnId) || 0) + 1)
  let pricing
  if (begun.rec !== null && RM.pricer !== null) {

    pricing = noteRecStep(begun.rec, { model: e2.model, effort: e2.effort, usage: u, pricer: RM.pricer, prev, startMs: begun.startMs, ttlMs: prev?.ttlMs ?? (R.ttlKnown ? R.ttlMs : 60 * 60 * 1000), changed: begun.changed === true, advisorCalls: advisorCallsIn(result), writeTtl: ttlMs ? ttlMs / 1000 : null, measured: begun.measured })
  }
  if (R.cacheStart && R.cacheStart !== started) await rtCacheStartSave($, R.cacheStart)
  return pricing
}



async function rtCacheStartLoad($) {
  const router = R
  if (router.cacheStartRead === true) return
  router.cacheStartRead = true
  if (router.cacheStart || !RM.home) return
  const sid = await safe($.session.id())
  if (typeof sid !== 'string' || sid === '' || sid.length > 64) return
  const path = pathIn(RM.home, DATA_DIR, CACHE_START_FILE)
  if (!(await safe($.fs.exists(path)))) return
  const saved = savedCacheStart(await safe($.fs.read(path)), sid)
  if (saved !== null && R === router && !router.cacheStart) router.cacheStart = saved
}

async function rtCacheStartSave($, start) {
  if (!RM.home) return
  const sid = await safe($.session.id())
  if (typeof sid !== 'string' || sid === '' || sid.length > 64) return
  const path = pathIn(RM.home, DATA_DIR, CACHE_START_FILE)
  const run = async () => {
    const old = (await $.fs.exists(path)) ? await $.fs.read(path) : ''
    await $.fs.write(path, cacheStartText(old, sid, start))
  }
  RM.chain = RM.chain.then(run, run)
  try {
    await RM.chain
  } catch (err) {
    await rtNoteError($, 'cache.start', err, { count: false })
  }
}




async function rtComplete($, e) {
  if (!RM.ready || e.agentId) return
  try { await rtTaskComplete($, e) } catch (_) {}
  const n = RM.turnSteps.get(e.turnId) || 0
  RM.turnSteps.delete(e.turnId)
  if (n > 0) R.stats.turns += 1
  const rec = RM.byTurn.get(e.turnId) || null
  if (rec === null) return
  RM.byTurn.delete(e.turnId)
  if (e.reason === 'error' || e.isAborted) clearRouteHold(R)
  noteTurnDone(R, rec)
  usageSession.finalize(rec)

  if (!rec.decided) settleNone(R, rec, 'off', 'off')



  if (rec.routed && rec.steps === 0 && e.reason === 'error' && !R.stopped) {
    R.stopped = true
    rec.error = 'routed_request_rejected'
    R.lastError = 'routed_request_rejected'
    await rtNoteError($, 'turn.complete', new Error('routed_turn_failed'), { count: false })
    say($, TEXT.stopped)
    $.ui.invalidate('ui.render')
  }
  await rtWriteRows($, [rec])
}

async function rtEnd($, e, routingWasOn = R.armed) {
  if (e?.reason === 'clear') { try { await rtDropTask($, routingWasOn) } catch (_) {}; RM.resumeFacts = null }
  if (e && (e.reason === 'clear' || e.reason === 'resume')) {
    RM.loadedSid = null
    RM.task = null
    RM.bound = null
    RM.restoredProvenance = null
    RM.explicitModel = null
    RM.taskTurns = new Map()
    RM.explicitEffort = null
    usageSession.invalidateReporting()
    if (usageReport) usageReport.dispose()
    usageSession = newUsageSession()
    usageIdentity = null
    R.armed = false
    RM.requestEpoch += 1
    RM.typedPrompts = []
    RM.unseenHistory = e.reason === 'resume'
    if (RM.outcomes && typeof RM.outcomes.restart === 'function') RM.outcomes.restart()
  }
  if (!RM.ready) return
  const open = []
  for (const rec of RM.byTurn.values()) {
    if (!rec.decided) settleNone(R, rec, 'off', 'off')
    if (!rec.done) {
      noteTurnDone(R, rec)
      open.push(rec)
    }
  }
  RM.byTurn.clear()
  if (open.length > 0) await rtWriteRows($, open)

  if (e && (e.reason === 'clear' || e.reason === 'resume')) {
    const flags = { killed: R.killed, cardBad: R.cardBad }
    R = newRouter()
    R.killed = flags.killed
    R.cardBad = flags.cardBad
    RM.pending = null
    RM.turnSteps.clear()
    await rtGates($)
    if (e.reason === 'clear') await rtAutoArm($)
  }
}




async function rtWriteRows($, recs) {
  const nowMs = await $.clock.now()
  RM.nowMs = nowMs
  const sid = await safe($.session.id())
  const rows = recs.map((rec) => decisionRow(R, rec, { nowMs, sessionId: typeof sid === 'string' ? sid : null }))
  await rtAppendRows({ exists: (path) => $.fs.exists(path), read: (path) => $.fs.read(path), write: (path, text) => $.fs.write(path, text) }, rows, nowMs)
}

async function rtAppendRows(access, rows, nowMs) {
  const run = () => rtWriteFile(access, rows, nowMs)
  RM.chain = RM.chain.then(run, run)
  try {
    await RM.chain
  } catch (err) {

    R.lastError = 'decisions.write'
  }
}

async function rtWriteFile(access, rows, nowMs) {
  if (!RM.home) return
  const day = dayOf(nowMs)
  if (RM.day !== day) {
    RM.day = day
    RM.part = 0
  }
  RM.logTag ||= Math.random().toString(36).slice(2) + Math.random().toString(36).slice(2)
  const dir = pathIn(RM.home, RT_DIR, 'decisions')
  const addLen = rows.reduce((n, r) => n + JSON.stringify(r).length + 1, 0)
  for (let part = RM.part; part < LOG_MAX_PARTS; part++) {
    const path = pathIn(dir, day + '-' + RM.logTag + (part === 0 ? '' : '-' + (part + 1)) + '.jsonl')
    let text = ''
    if (await access.exists(path)) text = await access.read(path)
    if (text.length + addLen > LOG_PART_CAP) continue
    await access.write(path, mergeRows(text, rows))
    RM.part = part
    return
  }

}






async function rtNoteError($, where, err, opt) {
  const o = opt || {}
  if (o.count !== false) {
    R.errors += 1
    R.lastError = 'internal'
  }
  if (RM.home) {
    const nowMs = typeof RM.nowMs === 'number' && RM.nowMs > 0 ? RM.nowMs : Date.now()
    RM.errQueue.push(isoOf(nowMs) + ' ' + where + ' ' + safeErr(err, [pluginKey(), validKey(pluginKey()), ...(o.secrets || [])]) + '\n')
    if (RM.errQueue.length > 50) RM.errQueue.shift()
  }
  if (R.errors >= MAX_ERRORS && !R.errorsOff) {
    R.errorsOff = true
    say($, TEXT.quiet)
  }
}






async function rtPlanCheck($, current) {
  try {
    const key = await readKey(iqAccess($))
    if (typeof key !== 'string' || key.trim() === '') return null
    const { base, dev } = destinationFrom(await safe($.settings.read({ source: 'user' })))
    const req = usageRequest({ base, key: key.trim(), version: RT_VERSION, dev })
    const ms = deadlineFrom(await safe($.env.get('IQ_ROUTER_DEADLINE_MS')))
    if (!req || await trafficOff(iqAccess($)) || !current()) return null
    if (LIMIT_AWARE_ENABLED) {
      await refreshLimits($)
      if (noUsage(await $.clock.now()) || !current()) return null
    }
    let response = null
    const job = $.http.fetch(req.url, req.init).then((res) => { response = res }, () => {})
    await rtRace($, job, ms)
    return response && response.status >= 200 && response.status < 300
      ? { plan: parseRoutingPlan(response.text), usage: routingUsage(response.text), key: key.trim() } : null
  } catch (_) { return null }
}

async function rtCommand($, e) {
  if (!userOrigin(e)) return {}
  const arg = (typeof e.args === 'string' ? e.args : '').trim().toLowerCase()
  const intent = arg === 'off' || arg === 'on' && KEEP_ROUTING_ON_ENABLED === true ? ++routingIntent : routingIntent
  const generation = sessionGeneration
  let offSave = null
  if (arg === 'off') {
    sessionOff = true
    authOff()
    rtDisarm()
    if (R.pause && R.pause.kind === 'plan' && R.pause.posted !== true) R.pause = null
    cancelRouteWork()

    if (KEEP_ROUTING_ON_ENABLED === true || State.getSetting('keepRoutingOn') === true) {
      const io = iqAccess($)
      offSave = State.saveSettings({ keepRoutingOn: false }, (text, patch) => writeTrustedSettings(io, text, patch))
    }
    $.ui.invalidate('ui.render')
  }


  if (!(await ensureInteractive($))) return {}
  if (generation !== sessionGeneration || intent !== routingIntent) return {}
  const nowMs = await $.clock.now()
  RM.nowMs = nowMs
  if (arg === 'on') {
    const router = R, runtime = RM, requestEpoch = RM.requestEpoch
    const current = () => R === router && RM === runtime && RM.requestEpoch === requestEpoch && generation === sessionGeneration && intent === routingIntent
    if (!RM.ready) return { text: TEXT.cardChanged }
    if (credentials && (State.getSetting('authBlocked') === true || credentials.read() === LOGGED_OUT_KEY)) {



      const key = await readKey({ ...iqAccess($), configured: () => credentials.read() })
      if (!current()) return { text: TEXT.off }
      if (!key) return { text: TEXT.noKey }
      const home = await trustedSettingsHome(iqAccess($))
      if (!home || !(await State.saveSettings({ authBlocked: false }, (text, patch) => writeTrustedSettings(iqAccess($), text, patch), () => generation === sessionGeneration && intent === routingIntent))) {
        return { text: TEXT.off }
      }
      credentials.reauthorize()
    }
    authCancel()
    sessionOff = false
    await rtGates($)
    if (!current()) return { text: TEXT.off }
    if (R.killed) return { text: TEXT.killed }
    if (!R.hasKey) return { text: TEXT.noKey }
    if (!RM.home) return { text: TEXT.noHome }
    if (R.stopped) return { text: TEXT.stopped }
    if (R.pause?.kind === 'plan' || isFreePlan(R.plan)) {
      if (!runtime.planProbe || runtime.planProbe.epoch !== requestEpoch) {
        runtime.planProbe = { epoch: requestEpoch, job: rtPlanCheck($, current) }
      }
      const probe = runtime.planProbe
      const answer = await probe.job
      if (runtime.planProbe === probe) runtime.planProbe = null
      if (!current()) return { text: TEXT.off }
      if (!answer?.plan || !['personal', 'paying', 'team', 'enterprise'].includes(answer.plan.tier)) {
        R.armed = false
        if (R.pause?.kind !== 'plan') { R.pause = { kind: 'plan' }; R.pauseNoted = true }
        $.ui.invalidate('ui.render')
        return { text: planPauseText(R) }
      }
      R.plan = answer.plan
      if (typeof answer.key === 'string') usageEntitlement(answer.key, true)
      noteRoutingUsage(R, answer.usage, nowMs)
      if (R.pause?.kind === 'plan') R.pause = null
      R.pauseNoted = false
      $.ui.invalidate('ui.render')
    }
    if (KEEP_ROUTING_ON_ENABLED === true) {
      const saved = await State.saveSettings({ keepRoutingOn: true, routingEligible: true },
        (text, patch) => writeTrustedSettings(iqAccess($), text, patch), current)
      if (!current()) return { text: TEXT.off }
      if (!saved) return { text: TEXT.off + ' Could not save routing on for this device. Try /iq Settings.' }
    }
    if (LIMIT_AWARE_ENABLED) {
      await refreshLimits($)
      if (!current()) return { text: TEXT.off }
    }
    if (!R.armed && !R.plan && !(LIMIT_AWARE_ENABLED && noUsage(nowMs))) {
      if (!runtime.planProbe || runtime.planProbe.epoch !== requestEpoch) {
        runtime.planProbe = { epoch: requestEpoch, job: rtPlanCheck($, current) }
      }
      const probe = runtime.planProbe
      const answer = await probe.job
      if (runtime.planProbe === probe) runtime.planProbe = null
      if (!current()) return { text: TEXT.off }
      if (R.pause && R.pause.kind === 'plan') return { text: planPauseText(R) }
      if (answer) {
        R.plan = answer.plan
        noteRoutingUsage(R, answer.usage, nowMs)
      }
    }
    if (isFreePlan(R.plan)) {
      await persistPlanRestriction('plan_required', iqAccess($), State)
      if (!current()) return { text: TEXT.off }
      R.armed = false
      R.pause = { kind: 'plan' }
      R.pauseNoted = true
      $.ui.invalidate('ui.render')
      return { text: TEXT.pausedPlan }
    }
    await rtSettings($)
    if (!current()) return { text: TEXT.off }
    await rtGates($)
    if (!current()) return { text: TEXT.off }
    if (R.killed) return { text: TEXT.killed }
    if (!R.hasKey) return { text: TEXT.noKey }
    if (R.pause && R.pause.kind === 'plan') return { text: planPauseText(R) }
    if (R.stopped) return { text: TEXT.stopped }
    R.armed = true
    if (R.pause && R.pause.kind === 'auth') R.pause = null
    R.errorsOff = false
    R.errors = 0
    R.iqFails = 0
    $.ui.invalidate('ui.render')
    const lines = [onLine(R, nowMs)]
    if (serverMode()) lines.push(State.getSetting('subagentRouting') === true ? SUB_TEXT.pubStatusOn : SUB_TEXT.pubStatusOff)
    if (typeof rtNoticeLines === 'function') lines.push(...await rtNoticeLines($))
    return { text: lines.join('\n') }
  }
  if (arg === 'off') {
    if (offSave === null) return { text: TEXT.off }
    const saved = await offSave
    return { text: TEXT.off + ' ' + (saved ? 'Keep routing on is turned off on this device.' : 'This session is off, but Keep routing on could not be turned off; use /iq Settings.') }
  }
  if (arg === 'reset') {
    try { await rtDropTask($) } catch (_) {}
    R.resetNextRoute = true
    clearRouteHold(R)
    return { text: TEXT.reset }
  }
  if (arg === 'status' || arg === '') {
    if (RM.ready) await rtGates($)
    const lines = statusLines(R, nowMs)
    const session = sessionMeter(currentMeterView(false), T).session
    if (T.agentRun && State.getSetting('sessionEstimates') === true) session.remaining_likely_usd = T.agentRun.remainingLikelyUsd
    const measured = session.measured
    if (measured || session.goal_outlook || session.prompt_series?.length) lines.push(...sessionDisplayLines(session))
    if (R.armed && measured) lines.push(estimatedSavingsText(measured.saved_usd), SAVINGS_NOTE)
    if (KEEP_ROUTING_ON_ENABLED === true && State.getSetting('keepRoutingOn') === true && State.getSetting('routingEligible') === false && !lines.includes(TEXT.pausedPlan) && !lines.includes(TEXT.pausedPlanRefused)) lines.push(TEXT.pausedPlan)
    if (serverMode()) lines.push(State.getSetting('subagentRouting') === true ? SUB_TEXT.pubStatusOn : SUB_TEXT.pubStatusOff)
    if (typeof rtNoticeLines === 'function') lines.push(...await rtNoticeLines($))
    return { text: lines.map(displayText).join('\n') }
  }
  return { text: TEXT.usage }
}
