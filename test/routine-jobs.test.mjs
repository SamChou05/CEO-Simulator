import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { automations } from '../server/automations.mjs'
import { routineJobs } from '../server/routine-jobs.mjs'
import { routineStore } from '../server/routine-store.mjs'
import { Store } from '../server/store.mjs'
import { relayServer } from './helpers/relay-server.mjs'

const time = new Date(2027, 1, 24, 10, 30).getTime()
const routine = {
  name: 'Private client name',
  instructions: 'Write a weekly update.',
  fields: ['Progress', 'Next actions'],
}
const result = { title: 'Reviewable draft', output: 'Work is ready for review.' }
const previousInputs = ['Saved client example', 'Unshared client detail']
const fresh = ['This week’s shipped work', 'Confirm Friday’s agenda']
const replacement = ['This week’s revised work', 'Check next week’s commitments']
const spaceId = () => 'custom-' + randomUUID()
const plan = (options = {}) => ({
  instructions: 'Summarize progress and end with a request for decisions.',
  preference: 'Use active voice.',
  inputs: fresh,
  account: 'approved-codex',
  ...options,
})
const approval = (options = {}) => ({
  action: 'once',
  id: randomUUID(),
  revision: 1,
  plan: plan(),
  dueAt: null,
  ...options,
})

function setup(t, ask) {
  const store = new Store(':memory:')
  const { db } = store
  const space = spaceId()
  const other = spaceId()
  const calls = []
  for (const [id, name] of [
    [space, routine.name],
    [other, 'Other private client'],
  ])
    routineStore(db, { action: 'create', space: id, routine: { ...routine, name } })
  const jobs = routineJobs(db, (body, signal) => {
    calls.push({ body, signal })
    return ask ? ask(body, signal, calls.length) : result
  })
  t.after(() => {
    jobs.stop()
    store.close()
  })
  return { db, space, other, calls, jobs }
}

function clock(t) {
  t.mock.timers.enable({ apis: ['Date'], now: time })
  return (nextTime) => t.mock.timers.setTime(nextTime)
}

function jobFor(jobs, space, id) {
  return jobs.list(space).find((job) => job.id === id)
}

function command(jobs, space, action, id, fields = {}) {
  return jobs.act(space, { action, id, generation: jobFor(jobs, space, id).generation, ...fields })
}

test('a one-time approval is idempotent across concurrent ticks and sends only current approved inputs', async (t) => {
  const pending = Promise.withResolvers()
  const { db, jobs, calls, space, other } = setup(t, () => pending.promise)
  routineStore(db, {
    action: 'save',
    space,
    revision: 1,
    entry: {
      id: randomUUID(),
      title: 'Saved private title',
      output: 'Private historical output',
      inputs: previousInputs,
    },
  })
  const requested = approval()
  jobs.act(space, requested)
  jobs.act(space, requested)
  assert.equal(jobFor(jobs, space, requested.id).generation, 1)
  assert.equal(
    routineJobs(db, () => assert.fail('A second scheduler replaced the approved account')),
    jobs,
  )
  assert.throws(() => jobs.act(other, requested), { status: 409 })
  const first = jobs.tick()
  await jobs.tick()
  assert.equal(calls.length, 1)
  assert.equal(jobs.list(space)[0].status, 'running')
  assert.equal(jobFor(jobs, space, requested.id).generation, 2)
  assert.deepEqual(jobs.list(space)[0].plan.inputs, [])
  assert.equal(jobs.list(space)[0].runs[0].status, 'running')
  assert.deepEqual(calls[0].body, {
    mode: 'draft',
    routine: {
      name: 'Routine report',
      fields: routine.fields,
      instructions: requested.plan.instructions + '\n\n' + requested.plan.preference,
    },
    inputs: fresh,
    account: 'approved-codex',
  })
  assert.doesNotMatch(
    JSON.stringify(calls[0].body),
    /private client|saved private title|historical output|saved client example/i,
  )

  pending.resolve(result)
  await first
  jobs.act(space, { ...requested, plan: { ...requested.plan, inputs: replacement } })
  await jobs.tick()
  assert.equal(calls.length, 1)
  assert.deepEqual(jobs.list(other), [])
  const [job] = jobs.list(space)
  assert.equal(job.id, requested.id)
  assert.equal(job.status, 'complete')
  assert.equal(job.generation, 3)
  assert.equal(job.dueAt, null)
  assert.deepEqual(job.plan.inputs, [])
  assert.deepEqual(
    job.runs.map(({ status, title, output, error }) => ({ status, title, output, error })),
    [{ status: 'complete', ...result, error: '' }],
  )
  assert.equal(routineStore(db, { action: 'inspect', space }).entries.length, 1)
})

test('weekly jobs require new approved inputs for each occurrence and disabling prevents the following run', async (t) => {
  const setTime = clock(t)
  const { jobs, calls, space } = setup(t)
  const dueAt = time + 60_000
  const requested = approval({ action: 'schedule', dueAt, plan: plan({ account: '' }) })
  jobs.act(space, requested)
  await jobs.tick()
  assert.equal(calls.length, 0)
  setTime(dueAt)
  await jobs.tick()
  assert.equal(calls.length, 1)
  assert.equal(Object.hasOwn(calls[0].body, 'account'), false)
  assert.deepEqual(calls[0].body.inputs, fresh)
  const next = new Date(dueAt)
  next.setDate(next.getDate() + 7)
  let [job] = jobs.list(space)
  assert.equal(job.dueAt, next.getTime())
  assert.equal(job.status, 'needs-input')
  assert.deepEqual(job.plan.inputs, [])

  command(jobs, space, 'supply', requested.id, { inputs: replacement })
  command(jobs, space, 'pause', requested.id)
  await jobs.tick()
  assert.equal(calls.length, 1)
  command(jobs, space, 'resume', requested.id)
  setTime(next.getTime())
  await jobs.tick()
  assert.deepEqual(
    calls.map(({ body }) => body.inputs),
    [fresh, replacement],
  )
  ;[job] = jobs.list(space)
  assert.equal(job.status, 'needs-input')
  assert.equal(job.runs.length, 2)

  command(jobs, space, 'supply', requested.id, { inputs: fresh })
  command(jobs, space, 'disable', requested.id)
  setTime(job.dueAt)
  await jobs.tick()
  assert.equal(calls.length, 2)
  assert.equal(jobs.list(space)[0].status, 'disabled')
  assert.deepEqual(jobs.list(space)[0].plan.inputs, [])
  assert.throws(() => command(jobs, space, 'resume', requested.id), { status: 409 })
})

test('a clock rollback during a weekly run cannot consume next week’s inputs in the same slot', async (t) => {
  const setTime = clock(t)
  const pending = Promise.withResolvers()
  const { jobs, calls, space } = setup(t, (_body, _signal, count) => (count === 1 ? pending.promise : result))
  const requested = approval({ action: 'schedule', dueAt: time + 60_000 })
  jobs.act(space, requested)
  setTime(requested.dueAt)
  const running = jobs.tick()
  assert.equal(calls.length, 1)
  setTime(time)
  pending.resolve(result)
  await running
  const completed = jobFor(jobs, space, requested.id)
  command(jobs, space, 'supply', requested.id, { inputs: replacement })
  setTime(requested.dueAt)
  await Promise.all([jobs.tick(), jobs.tick()])
  assert.equal(calls.length, 1)
  const next = new Date(requested.dueAt)
  next.setDate(next.getDate() + 7)
  assert.equal(completed.dueAt, next.getTime())
  setTime(next.getTime())
  await Promise.all([jobs.tick(), jobs.tick()])
  assert.deepEqual(
    calls.map(({ body }) => body.inputs),
    [fresh, replacement],
  )
})

test('a clock rollback between weekly claims defers the second job until its due time', async (t) => {
  const setTime = clock(t)
  const { jobs, calls, space } = setup(t, (_body, _signal, count) => {
    if (count === 1) setTime(time)
    return result
  })
  const dueAt = time + 60_000
  const first = approval({ action: 'schedule', dueAt })
  const second = approval({ action: 'schedule', dueAt, plan: plan({ inputs: replacement }) })
  jobs.act(space, first)
  jobs.act(space, second)
  setTime(dueAt)
  await jobs.tick()
  assert.equal(calls.length, 1)
  assert.equal(jobFor(jobs, space, second.id).status, 'scheduled')
  setTime(dueAt)
  await jobs.tick()
  assert.deepEqual(
    calls.map(({ body }) => body.inputs),
    [fresh, replacement],
  )
})

test('a clock rollback in a batch keeps an upcoming slot available for missing inputs', async (t) => {
  const setTime = clock(t)
  const next = new Date(time)
  next.setDate(next.getDate() + 7)
  const dueAt = next.getTime()
  const { jobs, calls, space } = setup(t, (_body, _signal, count) => {
    if (count === 2) setTime(dueAt - 60_000)
    return result
  })
  const waiting = approval({ action: 'schedule', dueAt: time })
  jobs.act(space, approval({ action: 'schedule', dueAt }))
  jobs.act(space, waiting)
  await jobs.tick()
  assert.equal(jobFor(jobs, space, waiting.id).status, 'needs-input')
  setTime(dueAt)
  await jobs.tick()
  assert.equal(jobFor(jobs, space, waiting.id).dueAt, dueAt)
  command(jobs, space, 'supply', waiting.id, { inputs: replacement })
  setTime(dueAt)
  await jobs.tick()
  assert.equal(calls.length, 3)
  assert.deepEqual(calls.at(-1).body.inputs, replacement)
})

test('competing windows and delayed supply replays cannot replace or recycle approved inputs', async (t) => {
  const setTime = clock(t)
  const { jobs, calls, space } = setup(t)
  const requested = approval({ action: 'schedule', dueAt: time + 1000 })
  jobs.act(space, requested)
  assert.throws(() => command(jobs, space, 'supply', requested.id, { inputs: replacement }), { status: 409 })
  setTime(requested.dueAt)
  await jobs.tick()
  const firstWindow = jobFor(jobs, space, requested.id)
  const secondWindow = jobFor(jobs, space, requested.id)
  const firstSupply = {
    action: 'supply',
    id: requested.id,
    generation: firstWindow.generation,
    inputs: replacement,
  }
  const secondSupply = {
    action: 'supply',
    id: requested.id,
    generation: secondWindow.generation,
    inputs: fresh,
  }
  const [winner, loser] = await Promise.allSettled([
    Promise.resolve().then(() => jobs.act(space, firstSupply)),
    Promise.resolve().then(() => jobs.act(space, secondSupply)),
  ])
  assert.equal(winner.status, 'fulfilled')
  assert.equal(loser.status, 'rejected')
  assert.equal(loser.reason.status, 409)
  const queued = jobFor(jobs, space, requested.id)
  assert.deepEqual(queued.plan.inputs, replacement)
  assert.equal(queued.generation, firstWindow.generation + 1)
  for (const action of ['pause', 'disable', 'cancel', 'resume', 'retry'])
    assert.throws(() => jobs.act(space, { action, id: requested.id, generation: firstWindow.generation }), {
      status: 409,
    })

  setTime(queued.dueAt)
  await jobs.tick()
  assert.deepEqual(
    calls.map(({ body }) => body.inputs),
    [fresh, replacement],
  )
  assert.throws(() => jobs.act(space, firstSupply), { status: 409 })
  const waiting = jobFor(jobs, space, requested.id)
  assert.deepEqual(waiting.plan.inputs, [])
  assert.equal(waiting.status, 'needs-input')
  setTime(waiting.dueAt + 1)
  assert.throws(() => command(jobs, space, 'supply', requested.id, { inputs: replacement }), { status: 409 })
  assert.equal(jobFor(jobs, space, requested.id).generation, waiting.generation)
  await jobs.tick()
  assert.equal(calls.length, 2)
  assert.ok(jobFor(jobs, space, requested.id).dueAt > waiting.dueAt)
})

test('a failed attempt clears inputs and can be retried only with fresh values and an explicit request', async (t) => {
  const { jobs, space, calls } = setup(t, (_, __, count) => {
    if (count === 1) throw new Error('Provider diagnostic contains unshared client detail')
    return result
  })
  const requested = approval()
  jobs.act(space, requested)
  await jobs.tick()
  const [failed] = jobs.list(space)
  assert.equal(failed.status, 'failed')
  assert.deepEqual(failed.plan.inputs, [])
  assert.match(failed.runs[0].error, /fresh inputs and retry/)
  assert.doesNotMatch(JSON.stringify(failed), /unshared client detail/)
  assert.throws(() => command(jobs, space, 'supply', requested.id, { inputs: ['only one'] }), {
    status: 400,
  })
  command(jobs, space, 'retry', requested.id)
  await jobs.tick()
  assert.equal(calls.length, 1)
  assert.equal(jobs.list(space)[0].status, 'needs-input')
  command(jobs, space, 'supply', requested.id, { inputs: replacement })
  await jobs.tick()
  assert.equal(calls.length, 2)
  assert.deepEqual(calls[1].body.inputs, replacement)
  assert.equal(calls[1].body.account, 'approved-codex')
  const [complete] = jobs.list(space)
  assert.equal(complete.status, 'complete')
  assert.deepEqual(
    complete.runs.map(({ status }) => status),
    ['complete', 'failed'],
  )
  assert.notEqual(complete.runs[0].id, complete.runs[1].id)
})

test('obsolete routine revisions are rejected before execution and during a running draft', async (t) => {
  const setTime = clock(t)
  const pending = Promise.withResolvers()
  const { db, jobs, calls, space } = setup(t, () => pending.promise)
  const future = approval({ action: 'schedule', dueAt: time + 60_000 })
  const now = approval()
  jobs.act(space, future)
  jobs.act(space, now)
  const running = jobs.tick()
  assert.equal(calls.length, 1)
  routineStore(db, {
    action: 'revise',
    space,
    revision: 1,
    plan: {
      routine: { ...routine, instructions: 'Draft content for the revised scope.' },
      sources: [0, 1],
      layout: 'columns',
      accent: 'default',
    },
  })
  pending.resolve(result)
  await running
  setTime(future.dueAt)
  await jobs.tick()
  assert.equal(calls.length, 1)
  for (const job of jobs.list(space)) {
    assert.equal(job.status, 'failed')
    assert.equal(job.runs[0].output, '')
    assert.match(job.runs[0].error, /routine changed/)
    assert.deepEqual(job.plan.inputs, [])
    assert.throws(() => command(jobs, space, 'retry', job.id), { status: 409 })
  }
  assert.throws(() => jobs.act(space, approval()), { status: 409 })
})

test('cancellation, disabling and shutdown abort inflight work and ignore late provider results', async (t) => {
  const pending = [Promise.withResolvers(), Promise.withResolvers(), Promise.withResolvers()]
  const { jobs, calls, space } = setup(t, (_, __, count) => pending[count - 1].promise)
  for (const [index, action] of ['cancel', 'disable', 'stop'].entries()) {
    const requested = approval()
    jobs.act(space, requested)
    const running = jobs.tick()
    assert.equal(calls.at(-1).signal.aborted, false)
    if (action === 'stop') assert.equal(jobs.stop(), undefined)
    else command(jobs, space, action, requested.id)
    assert.equal(calls.at(-1).signal.aborted, true)
    pending[index].resolve(result)
    await running
    assert.equal(calls.length, index + 1)
    const job = jobs.list(space).find(({ id }) => id === requested.id)
    assert.equal(job.status, { cancel: 'cancelled', disable: 'disabled', stop: 'failed' }[action])
    assert.equal(job.runs[0].status, action === 'stop' ? 'failed' : 'cancelled')
    assert.equal(job.runs[0].output, '')
    assert.deepEqual(job.plan.inputs, [])
  }
  await jobs.tick()
  assert.equal(calls.length, 3)
})

test('an actual process restart requires new inputs even for future and paused schedules', async (t) => {
  const setTime = clock(t)
  const folder = mkdtempSync(join(tmpdir(), 'relay-routine-jobs-'))
  const path = join(folder, 'relay.sqlite')
  t.after(() => rmSync(folder, { recursive: true, force: true }))
  const space = spaceId()
  const active = approval()
  const missed = approval({ action: 'schedule', dueAt: time + 1000 })
  const future = approval({ action: 'schedule', dueAt: time + 30_000 })
  const paused = approval({ action: 'schedule', dueAt: time + 35_000 })
  const retry = approval({ action: 'schedule', dueAt: time, plan: plan({ inputs: previousInputs }) })
  const module = (name) => JSON.stringify(new URL('../server/' + name + '.mjs', import.meta.url).href)
  const child = spawnSync(
    process.execPath,
    [
      '--input-type=module',
      '-e',
      `
    import { Store } from ${module('store')};
    import { routineStore } from ${module('routine-store')};
    import { routineJobs } from ${module('routine-jobs')};
    Date.now = () => ${time};
    const store = new Store(${JSON.stringify(path)});
    const space = ${JSON.stringify(space)};
    routineStore(store.db, { action:'create', space, routine: ${JSON.stringify(routine)} });
    let started = 0;
    const jobs = routineJobs(store.db, () => {
      if (++started === 1) throw new Error('Simulated failure');
      return new Promise(() => {});
    });
    const retry = ${JSON.stringify(retry)};
    jobs.act(space, retry);
    await jobs.tick();
    for (const action of ['retry', 'pause']) {
      jobs.act(space, { action, id:retry.id, generation:jobs.list(space)[0].generation });
      await jobs.tick();
    }
    for (const approval of ${JSON.stringify([active, missed, future, paused])}) jobs.act(space, approval);
    jobs.act(space, { action:'pause', id:${JSON.stringify(paused.id)}, generation:1 });
    void jobs.tick();
    process.exit(started === 2 ? 0 : 1);
  `,
    ],
    { encoding: 'utf8' },
  )
  assert.equal(child.status, 0, child.stderr)

  setTime(time + 20_000)
  const store = new Store(path)
  const calls = []
  const jobs = routineJobs(store.db, (body) => {
    calls.push(body)
    return result
  })
  t.after(() => {
    jobs.stop()
    store.close()
  })
  const rows = new Map(jobs.list(space).map((job) => [job.id, job]))
  assert.equal(rows.get(active.id).status, 'failed')
  assert.match(rows.get(active.id).runs[0].error, /closed during this run/)
  assert.equal(rows.get(missed.id).status, 'failed')
  assert.match(rows.get(missed.id).runs[0].error, /missed this run/)
  assert.equal(rows.get(future.id).status, 'needs-input')
  assert.equal(rows.get(future.id).dueAt, future.dueAt)
  assert.equal(rows.get(future.id).generation, 2)
  assert.equal(rows.get(paused.id).status, 'paused')
  assert.equal(rows.get(paused.id).dueAt, paused.dueAt)
  assert.deepEqual(rows.get(active.id).plan.inputs, [])
  assert.deepEqual(rows.get(missed.id).plan.inputs, [])
  assert.deepEqual(rows.get(future.id).plan.inputs, [])
  assert.deepEqual(rows.get(paused.id).plan.inputs, [])
  assert.equal(rows.get(retry.id).status, 'paused')
  assert.deepEqual(rows.get(retry.id).plan.inputs, [])
  command(jobs, space, 'resume', retry.id)
  const waiting = jobFor(jobs, space, retry.id)
  assert.equal(waiting.status, 'needs-input')
  assert.ok(waiting.dueAt > paused.dueAt)
  command(jobs, space, 'supply', retry.id, { inputs: fresh })
  await jobs.tick()
  assert.equal(calls.length, 0)
  jobs.act(space, future)
  assert.deepEqual(jobFor(jobs, space, future.id).plan.inputs, [])
  assert.throws(() => jobs.act(space, { action: 'supply', id: future.id, generation: 1, inputs: fresh }), {
    status: 409,
  })
  command(jobs, space, 'supply', future.id, { inputs: replacement })
  command(jobs, space, 'resume', paused.id)
  assert.equal(jobFor(jobs, space, paused.id).status, 'needs-input')
  setTime(future.dueAt)
  await jobs.tick()
  assert.deepEqual(
    calls.map(({ inputs }) => inputs),
    [replacement],
  )
  setTime(paused.dueAt)
  await jobs.tick()
  assert.equal(calls.length, 1)
  setTime(waiting.dueAt)
  await jobs.tick()
  assert.deepEqual(
    calls.map(({ inputs }) => inputs),
    [replacement, fresh],
  )
})

test('a login hold blocks model dispatch and cannot complete a held run with a late response', async (t) => {
  const pending = Promise.withResolvers()
  const { db, jobs, calls, space } = setup(t, () => pending.promise)
  const requested = approval()
  jobs.act(space, requested)
  const hold = (value) =>
    db
      .prepare(
        value
          ? 'INSERT INTO codex_login_holds(account) VALUES(?)'
          : 'DELETE FROM codex_login_holds WHERE account=?',
      )
      .run('approved-codex')
  hold(true)
  await jobs.tick()
  assert.equal(calls.length, 0)
  assert.equal(jobFor(jobs, space, requested.id).status, 'failed')
  assert.deepEqual(jobFor(jobs, space, requested.id).plan.inputs, [])
  assert.match(jobFor(jobs, space, requested.id).runs[0].error, /review the approved Codex login/i)

  hold(false)
  command(jobs, space, 'supply', requested.id, { inputs: replacement })
  assert.throws(() => command(jobs, space, 'supply', requested.id, { inputs: fresh }), { status: 409 })
  command(jobs, space, 'retry', requested.id)
  const running = jobs.tick()
  assert.equal(calls.length, 1)
  hold(true)
  pending.resolve(result)
  await running
  const job = jobFor(jobs, space, requested.id)
  assert.equal(job.status, 'failed')
  assert.equal(job.runs[0].output, '')
  assert.match(job.runs[0].error, /review the approved Codex login/i)
})

test('a scheduler wake-up six days late needs fresh inputs and an explicit retry', async (t) => {
  const setTime = clock(t)
  const { jobs, calls, space } = setup(t)
  const requested = approval({ action: 'schedule', dueAt: time + 1000 })
  jobs.act(space, requested)
  setTime(requested.dueAt + 6 * 24 * 60 * 60 * 1000)
  await jobs.tick()
  const failed = jobFor(jobs, space, requested.id)
  assert.equal(failed.status, 'failed')
  assert.equal(calls.length, 0)
  assert.deepEqual(failed.plan.inputs, [])
  assert.match(failed.runs[0].error, /missed this run/i)
  command(jobs, space, 'retry', requested.id)
  setTime(failed.dueAt + 1)
  command(jobs, space, 'supply', requested.id, { inputs: replacement })
  await jobs.tick()
  assert.deepEqual(
    calls.map(({ body }) => body.inputs),
    [replacement],
  )
})

test('completion storage failures retry the same receipt and persistent failures leave a reviewable status', async (t) => {
  const { db, jobs, calls, space } = setup(t)
  function failCompletion() {
    db.exec(`CREATE TRIGGER block_receipt BEFORE UPDATE ON desk_routine_jobs
      WHEN NEW.status='complete' BEGIN SELECT RAISE(ABORT, 'Scripted unavailable receipt storage'); END;`)
  }

  const first = approval()
  jobs.act(space, first)
  failCompletion()
  await assert.rejects(jobs.tick(), /unavailable receipt storage/)
  const waiting = jobFor(jobs, space, first.id)
  assert.equal(waiting.status, 'running')
  assert.equal(waiting.runs[0].status, 'running')
  db.exec('DROP TRIGGER block_receipt')
  await jobs.tick()
  assert.equal(calls.length, 1)
  const saved = jobFor(jobs, space, first.id)
  assert.equal(saved.status, 'complete')
  assert.equal(saved.runs[0].id, waiting.runs[0].id)
  assert.equal(saved.runs[0].output, result.output)

  const second = approval()
  jobs.act(space, second)
  failCompletion()
  await assert.rejects(jobs.tick(), /unavailable receipt storage/)
  await jobs.tick()
  assert.equal(calls.length, 2)
  const failed = jobFor(jobs, space, second.id)
  assert.equal(failed.status, 'failed')
  assert.deepEqual(failed.plan.inputs, [])
  assert.equal(failed.runs.length, 1)
  assert.equal(failed.runs[0].status, 'failed')
  assert.match(failed.runs[0].error, /could not save this draft/i)
  assert.equal(failed.runs[0].output, '')
})

test('an existing jobs table gains generations and review IDs without losing approvals', (t) => {
  const store = new Store(':memory:')
  t.after(() => store.close())
  const space = spaceId()
  routineStore(store.db, { action: 'create', space, routine })
  const first = routineJobs(store.db, () => assert.fail('A migrated approval ran unexpectedly'))
  const requested = approval()
  first.act(space, requested)
  first.stop()
  store.db.exec('ALTER TABLE desk_routine_jobs DROP COLUMN generation')
  store.db.exec('DROP INDEX desk_routine_review; ALTER TABLE desk_routine_jobs DROP COLUMN review_id')

  const next = routineJobs(store.db, () => assert.fail('A migrated approval ran unexpectedly'))
  const migrated = jobFor(next, space, requested.id)
  assert.equal(migrated.reviewId, undefined)
  assert.equal(migrated.generation, 1)
  assert.equal(migrated.status, 'scheduled')
  assert.deepEqual(migrated.plan, requested.plan)
  assert.throws(() => next.act(space, { action: 'pause', id: requested.id }), { status: 400 })
  command(next, space, 'pause', requested.id)
  assert.equal(jobFor(next, space, requested.id).generation, 2)
})

test('rejects malformed approvals, wrong scope, missing fresh data and unapproved schedule changes', async (t) => {
  const { jobs, space, calls } = setup(t)
  assert.throws(() => jobs.list('today'), { status: 400 })
  for (const bad of [
    approval({ id: 'not-a-job-id' }),
    approval({ plan: plan({ inputs: ['', 'Fresh'] }) }),
    approval({ plan: plan({ inputs: ['x'.repeat(8001), 'Fresh'] }) }),
    approval({ plan: plan({ account: 'account with spaces' }) }),
    approval({ plan: plan({ instructions: 'x'.repeat(1995), preference: 'Too long' }) }),
    approval({ plan: { ...plan(), title: 'Unapproved title' } }),
    approval({ dueAt: time }),
    approval({ action: 'schedule', dueAt: null }),
    approval({ action: 'schedule', dueAt: 1 }),
  ])
    assert.throws(() => jobs.act(space, bad), { status: 400 })
  assert.equal(jobs.list(space).length, 0)
  const requested = approval()
  jobs.act(space, requested)
  assert.throws(() => jobs.act(space, { ...requested, plan: plan({ account: 'different-account' }) }), {
    status: 409,
  })
  command(jobs, space, 'cancel', requested.id)
  await jobs.tick()
  assert.equal(calls.length, 0)
  assert.deepEqual(jobs.list(space)[0].plan.inputs, [])
})

test('cancelling a weekly draft preserves the schedule and requires new inputs for the next week', async (t) => {
  const setTime = clock(t)
  const pending = Promise.withResolvers()
  const { jobs, calls, space } = setup(t, (_, __, count) => (count === 1 ? pending.promise : result))
  const requested = approval({ action: 'schedule', dueAt: time + 1000 })
  const { id } = requested
  jobs.act(space, requested)
  setTime(requested.dueAt)
  const running = jobs.tick()
  const { generation } = jobFor(jobs, space, id)
  command(jobs, space, 'cancel', id)
  assert.ok(calls[0].signal.aborted)
  pending.resolve(result)
  await running
  const cancelled = jobFor(jobs, space, id)
  assert.equal(cancelled.status, 'needs-input')
  assert.equal(cancelled.runs[0].status, 'cancelled')
  assert.equal(cancelled.runs[0].output, '')
  assert.deepEqual(cancelled.plan.inputs, [])
  const next = new Date(requested.dueAt)
  next.setDate(next.getDate() + 7)
  assert.equal(cancelled.dueAt, next.getTime())
  assert.throws(() => jobs.act(space, { action: 'cancel', id, generation }), { status: 409 })
  assert.throws(() => command(jobs, space, 'cancel', id), { status: 409 })
  command(jobs, space, 'supply', id, { inputs: replacement })
  await jobs.tick()
  assert.equal(calls.length, 1)
  setTime(cancelled.dueAt)
  await jobs.tick()
  assert.equal(calls.length, 2)
  assert.deepEqual(calls[1].body.inputs, replacement)
  assert.deepEqual(
    jobFor(jobs, space, id).runs.map((run) => run.status),
    ['complete', 'cancelled'],
  )
})

test('only a completed run in this workspace and routine revision can back a saved entry', async (t) => {
  const { db, jobs, space, other } = setup(t, (_, __, call) => (call === 1 ? null : result))
  const entry = { ...result, id: randomUUID(), inputs: fresh }
  const save = (runId, overrides) =>
    routineStore(db, { action: 'save', space, revision: 1, runId, entry, ...overrides })
  for (const bad of [null, undefined, '', 123, [randomUUID()], '00000000-0000-1000-8000-000000000000'])
    assert.throws(() => save(bad), { status: 400 })
  assert.throws(() => save(randomUUID()), { status: 409 })

  jobs.act(space, approval())
  const tick = jobs.tick()
  const running = jobs.list(space)[0].runs[0]
  assert.equal(running.status, 'running')
  assert.throws(() => save(running.id), { status: 409 })
  await tick
  assert.equal(jobs.list(space)[0].runs[0].status, 'failed')
  assert.throws(() => save(running.id), { status: 409 })

  jobs.act(space, approval())
  await jobs.tick()
  const [job] = jobs.list(space)
  const runId = job.runs[0].id
  assert.throws(() => save(job.id), { status: 409 })
  assert.throws(() => save(runId, { space: other }), { status: 409 })
  assert.throws(() => routineStore(db, { action: 'save', space, entry: { ...entry, runId } }), {
    status: 400,
  })
  routineStore(db, {
    action: 'revise',
    space,
    revision: 1,
    plan: { routine, sources: [1, 0], layout: 'columns', accent: 'default' },
  })
  assert.throws(() => save(runId), { status: 409 })
  assert.throws(() => save(runId, { revision: 2 }), { status: 409 })
  for (const id of [space, other])
    assert.deepEqual(routineStore(db, { action: 'inspect', space: id }).entries, [])
})

test('identical content in separate runs or an ordinary entry does not claim another report', async (t) => {
  const { db, jobs, space } = setup(t)
  const save = (source) =>
    routineStore(db, {
      action: 'save',
      space,
      entry: { id: randomUUID(), ...result, inputs: fresh },
      ...source,
    })
  assert.equal(Object.hasOwn(save(), 'runId'), false)
  jobs.act(space, approval())
  jobs.act(space, approval())
  await jobs.tick()
  for (const job of jobs.list(space)) {
    const runId = job.runs[0].id
    assert.equal(save({ runId }).runId, runId)
    assert.throws(() => save({ runId }), {
      status: 409,
      message: 'This report was already saved. Your draft is still here.',
    })
  }
  assert.equal(routineStore(db, { action: 'open', space }).entries.length, 3)
})

test('competing edits to one scheduled report save and learn once across requests and restart', async (t) => {
  const relay = relayServer('report-save')
  t.after(() => relay.cleanup())
  const space = spaceId()
  const store = new Store(relay.db)
  const jobs = routineJobs(store.db, () => result)
  let runId
  try {
    routineStore(store.db, { action: 'create', space, routine })
    const setTime = clock(t)
    jobs.act(space, approval({ action: 'schedule', dueAt: time + 100 }))
    setTime(time + 100)
    await jobs.tick()
    runId = jobs.list(space)[0].runs[0].id
  } finally {
    t.mock.timers.reset()
    jobs.stop()
    store.close()
  }

  const origin = await relay.start()
  async function post(body, path = 'routines') {
    const response = await fetch(origin + '/api/desks/' + path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: origin },
      body: JSON.stringify({ space, ...body }),
    })
    return { status: response.status, ...(await response.json()) }
  }
  const save = (entry) => post({ action: 'save', revision: 1, runId, entry })
  const duplicate = { status: 409, error: 'This report was already saved. Your draft is still here.' }
  const entries = [
    { ...result, inputs: fresh, id: randomUUID() },
    { title: 'Edited title', output: 'Edited report', inputs: replacement, id: randomUUID() },
  ]
  assert.equal((await post({ action: 'learning', enabled: true }, 'automations')).status, 200)
  const responses = await Promise.all(entries.map(save))
  assert.deepEqual(responses.map(({ status }) => status).sort(), [200, 409])
  const i = responses.findIndex(({ status }) => status === 200)
  const winner = entries[i]
  const other = entries[1 - i]
  const saved = responses[i].result
  assert.deepEqual(saved, { ...winner, runId, createdAt: saved.createdAt, revision: 1 })
  assert.deepEqual(responses[1 - i], duplicate)
  await relay.stop()
  assert.equal(await relay.start(), origin)
  assert.deepEqual((await save(winner)).result, saved)
  assert.equal((await save({ ...winner, output: 'Another edit' })).status, 409)
  assert.deepEqual(await save(other), duplicate)
  const state = await post({ action: 'inspect' })
  assert.equal(state.historyRevision, 1)
  assert.deepEqual(state.result.entries, [saved])
  assert.equal((await post({ action: 'open' })).result.entries[0].runId, runId)
  const { learning } = (await post({ action: 'inspect' }, 'automations')).result
  assert.deepEqual(
    learning.observations.map(({ id }) => id),
    [winner.id],
  )

  assert.equal((await post({ action: 'remove', id: winner.id })).historyRevision, 2)
  const removed = await save(winner)
  assert.equal(removed.status, 409)
  assert.match(removed.error, /entry was removed/)
  const replacementSave = await save(other)
  assert.equal(replacementSave.historyRevision, 3)
  assert.equal(replacementSave.result.runId, runId)
  assert.equal(replacementSave.result.id, other.id)
})

function review(job, decision, expected = 0) {
  return { action: 'review-report', id: job.id, runId: job.runs[0].id, expected, decision }
}

test('report reviews require the exact workspace, job and completed run', async (t) => {
  const { jobs, space, other } = setup(t, (_, __, call) => (call === 1 ? null : result))
  jobs.act(space, approval())
  const failing = jobs.tick()
  const first = review(jobs.list(space)[0], 'accepted')
  assert.throws(() => jobs.act(space, first), { status: 409 })
  await failing
  assert.throws(() => jobs.act(space, first), { status: 409 })
  jobs.act(space, approval())
  const active = jobs.tick()
  const cancel = jobs.list(space)[0]
  command(jobs, space, 'cancel', cancel.id)
  await active
  assert.throws(() => jobs.act(space, review(cancel, 'declined')), { status: 409 })

  jobs.act(space, approval())
  jobs.act(space, approval())
  jobs.act(other, approval())
  await jobs.tick()
  const before = jobs.list(space)
  const foreign = jobs.list(other)
  const request = review(before[0], 'accepted')
  for (const bad of [
    { id: 'invalid' },
    { runId: [request.runId] },
    { runId: 'bad-id' },
    { decision: 'approve' },
    { expected: null },
    { expected: -1 },
    { expected: 1.5 },
    { expected: '0' },
    { expected: Number.MAX_SAFE_INTEGER },
    { generation: 1 },
    { output: 'replacement' },
  ])
    assert.throws(() => jobs.act(space, { ...request, ...bad }), { status: 400 })
  for (const bad of [
    { id: before[1].id },
    { runId: foreign[0].runs[0].id },
    { runId: randomUUID() },
    { id: randomUUID() },
    { expected: 1 },
    { decision: 'pending' },
  ])
    assert.throws(() => jobs.act(space, { ...request, ...bad }), { status: 409 })
  assert.throws(() => jobs.act(other, request), { status: 409 })
  assert.deepEqual(jobs.list(space), before)
  assert.deepEqual(jobs.list(other), foreign)
})

test('reviewing an earlier report leaves saved copies, learning, scheduled inputs and due work alone', async (t) => {
  const setTime = clock(t)
  const { db, jobs, calls, space } = setup(t)
  const api = automations(db)
  const requested = approval({ action: 'schedule', dueAt: time + 100 })
  jobs.act(space, requested)
  setTime(requested.dueAt)
  await jobs.tick()
  const [first] = jobs.list(space)
  api.request({ space, action: 'learning', enabled: true })
  routineStore(db, {
    space,
    action: 'save',
    runId: first.runs[0].id,
    entry: { ...result, id: randomUUID(), output: 'My edited version', inputs: fresh },
  })
  command(jobs, space, 'supply', requested.id, { inputs: replacement })
  setTime(first.dueAt)
  await jobs.tick()
  command(jobs, space, 'supply', requested.id, { inputs: fresh })
  const before = api.request({ space, action: 'inspect' })
  const saved = routineStore(db, { space, action: 'inspect' })
  setTime(before.jobs[0].dueAt)
  const request = { space, ...review(first, 'declined') }
  assert.throws(() => api.request({ ...request, generation: 4 }), { status: 400 })
  const reviewed = api.request(request)
  assert.equal(calls.length, 2)
  before.jobs[0].runs[1].review = { decision: 'declined', version: 1 }
  assert.deepEqual(reviewed, before)
  assert.deepEqual(routineStore(db, { space, action: 'inspect' }), saved)
})

test('an interrupted migration leaves the original report history ready to retry', async (t) => {
  const { db, jobs, space } = setup(t)
  jobs.act(space, approval())
  await jobs.tick()
  const before = jobs.list(space)
  jobs.stop()
  // Force the final index creation to fail after adding the review table.
  db.exec(`
    DROP TABLE desk_routine_report_reviews;
    DROP INDEX desk_routine_review;
    CREATE TABLE desk_routine_review (id TEXT);
  `)
  assert.throws(() => routineJobs(db), /desk_routine_review/)
  assert.equal(
    db.prepare("SELECT 1 FROM sqlite_schema WHERE name='desk_routine_report_reviews'").get(),
    undefined,
  )
  db.exec('DROP TABLE desk_routine_review')
  const retry = routineJobs(db)
  assert.deepEqual(retry.list(space), before)
  retry.stop()
})

test('legacy reports gain one durable decision across competing requests, retry, undo and restart', async (t) => {
  const relay = relayServer('report-review')
  t.after(() => relay.cleanup())
  const space = spaceId()
  const store = new Store(relay.db)
  const jobs = routineJobs(store.db, () => result)
  let original
  try {
    routineStore(store.db, { action: 'create', space, routine })
    const now = Date.now()
    t.mock.timers.enable({ apis: ['Date'], now })
    for (let i = 0; i < 3; i++) jobs.act(space, approval({ action: 'schedule', dueAt: now + 100 }))
    t.mock.timers.tick(100)
    await jobs.tick()
    command(jobs, space, 'disable', jobs.list(space)[0].id)
    original = jobs.list(space)
    store.db.exec('DROP TABLE desk_routine_report_reviews')
  } finally {
    t.mock.timers.reset()
    jobs.stop()
    store.close()
  }

  const origin = await relay.start()
  async function post(action = { action: 'inspect' }) {
    const response = await fetch(origin + '/api/desks/automations', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: origin },
      body: JSON.stringify({ space, ...action }),
    })
    const { result } = await response.json()
    return { status: response.status, jobs: result?.jobs }
  }
  const { jobs: before } = await post()
  const [disabled, active, control] = before
  assert.deepEqual(disabled, original[0])
  assert.equal(active.runs[0].review, undefined)
  const choices = [review(active, 'accepted'), review(active, 'declined')]
  const responses = await Promise.all(choices.map(post))
  assert.deepEqual(responses.map(({ status }) => status).sort(), [200, 409])
  const i = responses.findIndex(({ status }) => status === 200)
  const winner = choices[i]
  active.runs[0].review = { decision: winner.decision, version: 1 }
  assert.deepEqual(responses[i].jobs, before)
  assert.deepEqual(await post(winner), responses[i])
  assert.equal((await post({ ...choices[1 - i], expected: 1 })).status, 409)
  assert.equal((await post({ ...winner, expected: 1 })).status, 409)
  const undo = review(active, 'pending', 1)
  active.runs[0].review = { decision: 'pending', version: 2 }
  assert.deepEqual((await post(undo)).jobs, before)
  assert.equal((await post(winner)).status, 409)
  const accepted = review(disabled, 'accepted')
  disabled.runs[0].review = { decision: 'accepted', version: 1 }
  assert.deepEqual((await post(accepted)).jobs, before)
  await relay.stop()
  assert.equal(await relay.start(), origin)
  // Startup invalidates prior profile approvals for both active schedules.
  // Reviews must not advance the job generation beyond that same reset.
  const { jobs: reopened } = await post()
  assert.equal(reopened[2].generation, control.generation + 1)
  active.generation++
  control.generation++
  assert.deepEqual(reopened, before)
  assert.deepEqual((await post(undo)).jobs, reopened)
  assert.deepEqual((await post(accepted)).jobs, reopened)
  assert.equal((await post(winner)).status, 409)
  const again = { ...winner, expected: 2 }
  active.runs[0].review = { decision: winner.decision, version: 3 }
  assert.deepEqual((await post(again)).jobs, before)
  assert.equal((await post(winner)).status, 409)
  assert.equal((await post(undo)).status, 409)
})
