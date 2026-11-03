import { measuredPace } from './measured_cost.js'

const money = (n) => Number.isFinite(n) && n >= 0
export const GOAL_HINT = '<hours>h | <minutes>m | <count> prompts | off | status'
export const GOAL_USAGE = 'iq-goal: use /iq-goal 3h, /iq-goal 90m, /iq-goal 40 prompts, /iq-goal off or /iq-goal status.'

export function parseGoalArgs(text) {
  const s = typeof text === 'string' ? text.trim().toLowerCase() : ''
  if (!s || s === 'status') return { op: 'status' }
  if (s === 'off') return { op: 'off' }
  const m = /^(\d+(?:\.\d+)?)\s*(h|m|prompts)$/.exec(s)
  if (!m) return { op: 'bad' }
  const n = Number(m[1])
  if (!money(n) || n <= 0) return { op: 'bad' }
  if (m[2] === 'prompts') return Number.isSafeInteger(n) ? { op: 'set', kind: 'prompts', prompts: n } : { op: 'bad' }
  const durationMs = n * (m[2] === 'h' ? 3600000 : 60000)
  return Number.isSafeInteger(durationMs) ? { op: 'set', kind: 'hours', durationMs } : { op: 'bad' }
}

export function validGoal(goal) {
  return goal && (goal.kind === 'hours' && money(goal.deadlineMs) ||
    goal.kind === 'prompts' && Number.isSafeInteger(goal.prompts) && goal.prompts > 0) ? goal : null
}

export function median(values) {
  if (!values.length) return null
  const a = values.slice().sort((a, b) => a - b), i = Math.floor(a.length / 2)
  return a.length % 2 ? a[i] : (a[i - 1] + a[i]) / 2
}



export function promptStats(series) {
  const rows = (Array.isArray(series) ? series : []).filter((p) => Array.isArray(p) && money(p[1]))
  const helpers = rows.filter((p) => p[2] === true).map((p) => p[1])
  const alone = rows.filter((p) => p[2] === false).map((p) => p[1])
  return { count: rows.length, median: median(rows.map((p) => p[1])),
    helpers: { count: helpers.length, median: median(helpers) },
    alone: { count: alone.length, median: median(alone) },
    shareKnown: helpers.length + alone.length === rows.length }
}

export function sessionOutlook({ goal, measured, series, nowMs, floor = false }) {
  if (!validGoal(goal)) return null
  const stats = promptStats(series), spentUsd = measured?.paid_usd
  if (floor) return { state: 'unavailable', floor: true, totalUsd: null, spentUsd: money(spentUsd) ? spentUsd : null }
  const pending = { state: 'pending', totalUsd: null, spentUsd: money(spentUsd) ? spentUsd : null }
  if (stats.count < 2 || !money(spentUsd) || measured?.paid_complete === false) return pending
  let remainingUsd
  if (goal.kind === 'hours') {
    const pace = measuredPace(measured)
    if (pace === null || !money(nowMs)) return pending
    remainingUsd = pace * Math.max(0, goal.deadlineMs - nowMs) / 3600000
  } else {
    const perPrompt = stats.shareKnown
      ? ((stats.helpers.median ?? 0) * stats.helpers.count + (stats.alone.median ?? 0) * stats.alone.count) / stats.count
      : stats.median
    remainingUsd = Math.max(0, goal.prompts - stats.count) * perPrompt
  }
  const totalUsd = spentUsd + remainingUsd
  return money(totalUsd) ? { state: 'available', totalUsd, spentUsd } : pending
}


export function goalBudgetStatus(spent, total, limit) {
  if (!money(spent)) return 'unavailable'
  if (spent >= limit) return 'over'
  return spent >= 0.8 * limit || money(total) && total > limit ? 'at_risk' : 'ok'
}
