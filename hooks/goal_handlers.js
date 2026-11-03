import { parseGoalArgs, validGoal, GOAL_HINT, GOAL_USAGE } from './lib/goal.js'
import { goalLine } from './lib/format.js'
import { sessionMeter } from './lib/tracker.js'
import { homeFrom } from './lib/traffic.js'
import { RT_DIR } from './lib/router.js'
import { userOrigin } from './lib/iq_client.js'

function goalAccess($) {
  return { exists: (path) => $.fs.exists(path), read: (path) => $.fs.read(path) }
}

let goalContext = null, home = null, session = null
const pathFor = (sid) => home && typeof sid === 'string' && sid ? home + '/' + RT_DIR + '/goal-' + encodeURIComponent(sid) + '.json' : null

export async function restoreGoal(access) {
  const ctx = goalContext
  const sid = ctx.getM().sessionId
  if (sid === session) return
  session = sid
  const path = pathFor(sid)
  try {
    if (path && await access.exists(path)) {
      const saved = JSON.parse(await access.read(path))
      if (saved.v === 1 && saved.sid === sid && ctx.getM().sessionId === sid) ctx.getT().goal = validGoal(saved.goal)
    }
  } catch (_) {}
}


export function registerGoal(on, ctx, changed) {
  goalContext = ctx
  home = null
  session = null
  const view = (nowMs) => sessionMeter({ session: {} }, ctx.getT(), nowMs).session.goal_outlook
  on('session.start', { isInteractive: [true, false] }, async ($, e, next) => {
    const out = await next(e)
    session = null
    home = homeFrom(await $.env.get('USERPROFILE'), await $.env.get('HOME'))
    await restoreGoal(goalAccess($))
    await $.command.register({ name: 'iq-goal', description: 'Estimate the whole session by an hours or prompts goal', argumentHint: GOAL_HINT, immediate: true })
    $.ui.invalidate('ui.render')
    changed()
    return out
  })
  on('command.run', { command: 'iq-goal' }, async ($, e) => {
    if (!userOrigin(e)) return {}
    const surfaces = ctx.getM().interactive ? [] : await $.session.surfaces()
    if (!ctx.getM().interactive && !(Array.isArray(surfaces) && surfaces.length)) return {}
    await restoreGoal(goalAccess($))
    const a = parseGoalArgs(e.args)
    if (a.op === 'bad') return { text: GOAL_USAGE }
    const t = ctx.getT(), nowMs = await $.clock.now()
    if (a.op === 'set' || a.op === 'off') {
      t.goal = a.op === 'off' ? null : a.kind === 'hours' ? { kind: 'hours', deadlineMs: nowMs + a.durationMs } : { kind: 'prompts', prompts: a.prompts }
      const path = pathFor(ctx.getM().sessionId)
      if (path) await $.fs.write(path, JSON.stringify({ v: 1, sid: ctx.getM().sessionId, goal: t.goal }) + '\n')
    }
    $.ui.invalidate('ui.render')
    changed()
    return { text: t.goal ? goalLine(view(nowMs)) : 'iq-goal: off. No session goal is set.' }
  })
}
