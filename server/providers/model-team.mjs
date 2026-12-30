import { randomUUID } from 'node:crypto'
import { assignmentVersion } from '../assignment-version.mjs'
import { setCodingTrace, codingTrace } from '../coding-trace.mjs'
import { addChat, addReply } from '../conversation.mjs'
import { checkDelegation, turnLead } from '../delegation-policy.mjs'
import { privateText } from '../files/private.mjs'
import { recordAttempt } from '../handoffs.mjs'
import { saveDraft } from '../runtime-writes.mjs'
import { startTrace } from '../traces.mjs'
import { canStartTurn, limitsOf, workerKey } from '../usage/budget.mjs'
import { saveDispatch } from '../turn-write.mjs'
import { check } from '../validation.mjs'
import { parsePlan, planPrompt, synthesisPrompt } from './team-plan.mjs'

const unavailable = 'Review the lead and helper subscriptions on a new task. No fallback was used.'
const budget = 'Allow at least three starts, one helper slot and two concurrent turns for a model team.'
const brief = (t) => ({ goal: t.title, context: t.context, expected: t.expected })

// Approval is for this assignment only. The native thread is just the queue
// owner. Its conversation, tools, checkout and provider are never inherited.
export function authorizeModelTeam(service, p, w, t, a, routes) {
  const [lead] = service.resolve([a.modelLeadKey])
  check(
    w.provider !== 'claude' &&
      !a.subagentKeys.includes(lead.key) &&
      [lead, ...routes].every(
        (r) => r.provider !== 'claude' || service.personal?.rows.some((row) => row.id === r.accountId),
      ),
    unavailable,
  )
  check(
    !t.files &&
      !t.requireCheck &&
      !t.checkAfterDelegation &&
      !t.deps.length &&
      !t.decisionRefs?.length &&
      !t.github &&
      !t.evidence &&
      !t.claudeHandoff &&
      (!a.completionUpdate || a.completionUpdate.mode === 'off'),
    'A model team accepts a goal, context and expected answer. Remove checkout requirements, references and handoffs.',
  )
  const limits = limitsOf(p)
  check(
    service.c.slots(p) &&
      (!limits.concurrent || limits.concurrent >= 2) &&
      service.c.capacity.settings.limit !== 1 &&
      (!limits.turns || limits.turns >= 3) &&
      (a.turnCeiling === undefined || a.turnCeiling >= 3),
    budget,
  )
  if (!a.expected) t.expected = 'Answer the question and distinguish evidence from uncertainty.'
  planPrompt(brief(t), routes, Math.min(3, t.delegation?.limit ?? 3))
  const { accountId, ...selection } = lead
  return selection
}

function remaining(p, t) {
  const root = 'task:' + t.id
  const tally = p.usage?.roots[root]
  return Math.min(
    (limitsOf(p).turns || Infinity) - (tally?.turns ?? 0),
    (p.usage?.ceilings?.[root] ?? Infinity) - (tally?.total ?? 0),
  )
}

// Synthesis occupies the lead's existing slot but consumes another start.
function chargeSynthesis(c, p, w, t, attempt) {
  check(remaining(p, t) > 0, budget)
  const root = 'task:' + t.id
  const key = workerKey(w)
  const prior = p.usage.roots[root]
  const worker = p.usage.workers[key]
  const usage = {
    ...p.usage,
    roots: { ...p.usage.roots, [root]: { ...prior, turns: prior.turns + 1, total: prior.total + 1 } },
    workers: { ...p.usage.workers, [key]: { ...worker, turns: worker.turns + 1 } },
  }
  attempt.synthesisAt = Date.now()
  try {
    saveDraft(c, p, { ...p, usage })
    p.usage = usage
  } catch (error) {
    delete attempt.synthesisAt
    throw error
  }
}

async function runTeam(c, p, w, t, run, job, delivery) {
  const service = c.subagents
  const { lead, routes, version, worker } = t.subagentGrant
  const confirm = () => {
    check(
      !service.closing &&
        !p.paused &&
        !c.runtimeWrites.hold(p) &&
        c.projects.includes(p) &&
        w.run === run &&
        !run.stop &&
        turnLead(w) &&
        !w.imported &&
        t.status === 'working' &&
        worker === w.id &&
        t.worker === worker &&
        version === assignmentVersion(t),
      unavailable,
    )
    service.resolve([lead.key])
  }
  confirm()
  check(!delivery && !t.attempts?.length && !t.subagents?.length && !t.parent && !t.continuation, unavailable)
  checkDelegation(p, t, undefined, run)
  const [owner, ...choices] = service.resolve([lead.key, ...routes.map((x) => x.key)])
  const limit = Math.min(3, t.delegation?.limit ?? 3, remaining(p, t) - 2)
  check(limit >= 1 && c.slots(p) > 0 && canStartTurn(p, w) && c.capacity.canSubmit(c.projects), budget)
  const request = planPrompt(brief(t), choices, limit)
  const attempt = recordAttempt(p, w, run, t)
  attempt.settings = run.settings = { model: owner.model, ...(owner.effort && { effort: owner.effort }) }
  run.subagentRoutes = routes
  saveDispatch(c, p, w, { attempt, deferred: [] })
  // The selected lead owns the whole plan and synthesis. Its queue worker
  // can belong to a different provider. Coordinator closes the trace.
  setCodingTrace(
    run,
    startTrace(c.store?.db, 'coding', {
      provider: owner.provider,
      operation: 'team',
      coverage: 'events',
      model: owner.model,
      project: p.id,
      worker: w.id,
      task: t.id,
    }),
  )
  attempt.turn = run.turn = 'team-' + randomUUID()
  addChat(w, 'user', t.title, run.key)
  c.activity(p, w.id, 'task', 'Text lead · ' + owner.account + ' · ' + owner.model, t.id)
  const ask = async (prompt) => {
    confirm()
    codingTrace(run)?.event('request.sent')
    const answer = await service.answer(owner, prompt, job, confirm)
    delete job.cancel
    confirm()
    check(
      typeof answer === 'string' &&
        answer.trim() &&
        answer.length <= 32000 &&
        answer.isWellFormed() &&
        !/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f\p{Bidi_Control}]/u.test(answer) &&
        !privateText(answer),
      unavailable,
    )
    codingTrace(run)?.event('result.received')
    return answer.trim()
  }
  const plan = parsePlan(await ask(request), choices, limit)
  if (plan.answer) return plan.answer
  const reports = []
  const pending = [...plan.requests]
  const authorize = (row) => {
    confirm()
    checkDelegation(p, t, undefined, run, row)
  }
  // Use multiple slots when available. A single profile may only support
  // one session at once. Finish each batch before reusing its account.
  while (pending.length) {
    const batch = []
    const busy = new Set()
    for (const item of [...pending]) {
      const { route, goal } = item
      const account = JSON.stringify([route.provider, route.accountId])
      if (busy.has(account)) continue
      if (!c.slots(p) || !canStartTurn(p, w) || !c.capacity.canSubmit(c.projects)) break
      busy.add(account)
      pending.splice(pending.indexOf(item), 1)
      batch.push(
        (async () => {
          authorize()
          check(remaining(p, t) >= 2, budget)
          service.choice(w, t, route.key)
          return service.consult(
            p,
            w,
            t,
            route,
            {
              route: route.key,
              goal,
              to: 'Helper ' + (plan.requests.indexOf(item) + 1),
              role: 'Text specialist',
            },
            undefined,
            authorize,
          )
        })(),
      )
    }
    check(batch.length, budget)
    const results = await Promise.allSettled(batch)
    for (const result of results) {
      check(result.status === 'fulfilled' && result.value?.status === 'completed', unavailable)
      reports.push(result.value)
    }
  }
  confirm()
  const final = synthesisPrompt(brief(t), reports)
  chargeSynthesis(c, p, w, t, attempt)
  c.activity(p, w.id, 'task', 'Returning helper reports to ' + owner.model, t.id)
  return ask(final)
}

export async function startModelTeam(c, p, w, t, delivery) {
  const run = (w.run = { key: randomUUID(), task: t.id, modelTeam: true, leadGrant: true })
  t.status = 'working'
  const job = { parent: t }
  const service = c.subagents
  service.liveTeams.add(run)
  service.jobs.add(job)
  const timer = setInterval(() => {
    if (w.run !== run || run.stop || !turnLead(w) || p.paused || service.closing || c.runtimeWrites.hold(p))
      job.cancel?.()
  }, 250)
  job.done = (async () => {
    try {
      const answer = await runTeam(c, p, w, t, run, job, delivery)
      if (w.run !== run) return
      if (!run.stop) {
        run.output = answer
        addReply(w, randomUUID(), answer)
      }
      await c.finish(p, w, { id: run.turn, status: run.stop ? 'interrupted' : 'completed' })
    } catch (error) {
      if (w.run !== run) return
      if (run.stop) return c.finish(p, w, { id: run.turn, status: 'interrupted' })
      c.fail(
        p,
        w,
        error?.message === budget
          ? budget
          : 'The model team could not finish. Check the task receipts, model choices, sign-in and limits. No fallback was used.',
      )
    } finally {
      clearInterval(timer)
      service.liveTeams.delete(run)
      service.jobs.delete(job)
    }
  })()
  await job.done
}
