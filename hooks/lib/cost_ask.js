
export const COST_ASK_WAIT_MS = 10 * 60 * 1000
export const COST_ASK_TIMEOUT_NOTE = 'IQ continued after 10 minutes with no answer to the cost question.'
export const COST_ASK_NO_ANSWER_NOTE = 'IQ continued with no answer to the cost question.'
export const COST_ASK_UNREACHABLE = 'IQ could not be reached, so this job will not stop to ask about cost.'
export const COST_ASK_STOP = 'The person chose to stop here because of cost. Wrap up with where things stand.'
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
const usd = x => (typeof x === 'number' || typeof x === 'string' && /^(0|[1-9][0-9]*)(\.[0-9]{1,6})?$/.test(x)) && Number.isFinite(Number(x)) && Number(x) >= 0 && Number(x) <= 999999.999999 ? Number(x) : null

export function parseCostAsk(action) {

  const d = action
  if (action?.type !== 'ask' || d?.kind !== 'budget' || d.question_code !== 'cost_over_threshold' ||
      !UUID.test(d.approval_id) || !['estimate', 'measured'].includes(d.basis) ||
      !Array.isArray(d.options) || d.options.length !== 2 || d.options[0] !== 'approve' || d.options[1] !== 'deny') return null
  const threshold = usd(d.threshold_usd), total = usd(d.total_usd), askAbove = usd(d.ask_above_usd)
  if (threshold === null || threshold <= 0 || total === null || askAbove === null || askAbove <= 0) return null
  return { id: d.approval_id, threshold, total, askAbove, basis: d.basis }
}

export function newCostAsk({ enabled, interactive, ask, status, toast, later, answer }) {
  let negotiated = false, threshold = null, failed = false, closed = false, toasted = false, stopped = false, wrapUp = false
  let highestRung = 0
  let pendingAsk = null, release = null, timer = null, abandon = null, steps = 0, reportedSpend = 0
  const seenIds = new Set(), seenRungs = new Set()
  const active = () => enabled() === true && !failed
  const notify = (fn, text) => { try { Promise.resolve(fn(text)).catch(() => {}) } catch (_) {} }
  const finish = () => { try { timer?.cancel() } catch (_) {}; timer = null; release?.(); release = null; pendingAsk = null }
  return {
    start(limits) {
      negotiated = true
      threshold = usd(limits?._cost_ask?.threshold_usd)
      if (threshold === 0) threshold = null
    },
    shouldReport(spend) {
      if (!active()) return false

      if (!negotiated) return ++steps % 8 === 1
      if (threshold === null) return false
      steps += 1
      return steps >= 8 || spend - reportedSpend >= threshold * 0.1
    },
    reported(spend) { steps = 0; reportedSpend = spend },
    receive(actions) {
      if (!active() || threshold === null || pendingAsk || stopped) return
      for (const action of Array.isArray(actions) ? actions : []) {
        const d = parseCostAsk(action)
        const rung = d && [1, 2, 4].find(n => d.threshold === threshold * n)
        if (!d || !rung || rung <= highestRung || d.askAbove !== threshold || seenIds.has(d.id) || seenRungs.has(d.threshold)) continue
        highestRung = rung
        seenIds.add(d.id); seenRungs.add(d.threshold)
        pendingAsk = new Promise(resolve => { release = resolve })
        let settled = false
        abandon = () => { settled = true; finish() }
        const choose = choice => {
          if (settled) return
          settled = true
          if (choice === 'Continue' || choice === 'Stop here') {
            stopped = choice === 'Stop here'
            wrapUp = stopped
            finish()
            try { Promise.resolve(answer(d.id, stopped ? 'deny' : 'approve')).catch(() => {}) } catch (_) {}
          } else {
            finish()
            notify(status, choice === 'timeout' ? COST_ASK_TIMEOUT_NOTE : COST_ASK_NO_ANSWER_NOTE)
          }
        }
        try { timer = later(COST_ASK_WAIT_MS, () => choose('timeout')) } catch (_) { choose(null); return }
        if (!interactive()) { choose(null); return }
        Promise.resolve().then(() => settled ? null : ask(
          'Over your $' + d.askAbove.toFixed(2) + ' for this job (' + (d.basis === 'estimate' ? 'estimate $' : '$') + d.total.toFixed(2) + (d.basis === 'measured' ? ' so far' : '') + '). Continue?',
          ['Continue', 'Stop here'],
        )).then(choose, () => choose(null))
        return
      }
    },
    humanPrompt() { stopped = false; wrapUp = false },
    resetRun() { if (abandon) abandon(); negotiated = false; threshold = null; highestRung = 0; steps = 0; seenIds.clear(); seenRungs.clear() },
    wait() { if (!enabled()) this.close(); return active() ? pendingAsk : null },
    async waitAt(later) {
      const hold = this.wait()
      if (!hold) return
      let deadline
      try {
        await Promise.race([hold, new Promise(resolve => {
          deadline = later(COST_ASK_WAIT_MS + 1000, () => { this.failOpen(); resolve() })
        })])
      } catch (_) { this.failOpen() }
      finally { try { deadline?.cancel() } catch (_) {} }
    },
    stepDenial(agentId, claim = true) {
      if (enabled() !== true || !stopped) return null
      if (agentId || !wrapUp) return COST_ASK_STOP
      if (claim) wrapUp = false
      return null
    },
    toolDenial() { return enabled() === true && stopped ? COST_ASK_STOP : null },
    failOpen() {
      if (!enabled()) return
      failed = true
      if (abandon) abandon()
      else finish()
      if (!toasted) { toasted = true; notify(toast, COST_ASK_UNREACHABLE) }
    },
    closed() { return closed },
    close() { closed = true; failed = true; if (abandon) abandon(); else finish() },
  }
}
