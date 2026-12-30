import { randomUUID } from 'node:crypto'
import { accountPattern } from './accounts/routing.mjs'
import { routineSpaces, routineStore, validateRoutineInputs } from './routine-store.mjs'

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/
const processOwner = randomUUID()
const schedulers = new WeakMap()
const week = 7 * 24 * 60 * 60 * 1000
const grace = 60 * 60 * 1000
const dateLimit = 8.64e15 - 2 * week
const commands = {
  'review-report': ['action', 'id', 'runId', 'expected', 'decision'],
  once: ['action', 'id', 'revision', 'plan', 'dueAt'],
  schedule: ['action', 'id', 'revision', 'plan', 'dueAt'],
  pause: ['action', 'id', 'generation'],
  disable: ['action', 'id', 'generation'],
  cancel: ['action', 'id', 'generation'],
  retry: ['action', 'id', 'generation'],
  resume: ['action', 'id', 'generation'],
  supply: ['action', 'id', 'generation', 'inputs'],
}

const changed = 'The routine changed. Approve a new plan for its current version.'
const staleJob = 'This automation changed. Refresh it and review the latest state before trying again.'
const interrupted = 'Relay closed during this run. Supply fresh inputs and retry.'
const missed = 'Relay missed this run. Supply fresh inputs and retry.'
const cancelled = 'This run was cancelled.'
const heldLogin = 'Review the approved Codex login before supplying fresh inputs and retrying.'
const lostResult = 'Could not save this draft. Check storage, then supply fresh inputs and retry.'

function fail(message, status = 400) {
  throw Object.assign(new Error(message), { status })
}

function requireSpace(space) {
  if (typeof space !== 'string' || !space.startsWith('custom-') || !uuid.test(space.slice(7)))
    fail('Choose a custom workspace for this automation.')
}

function exact(value, fields) {
  return (
    value !== null &&
    typeof value === 'object' &&
    Object.getPrototypeOf(value) === Object.prototype &&
    Object.keys(value).length === fields.length &&
    fields.every((key) => Object.hasOwn(value, key))
  )
}

function text(value, max) {
  return typeof value === 'string' && value.length <= max && value.isWellFormed() && !value.includes('\0')
}

function instructions(plan) {
  return plan.instructions + (plan.preference ? '\n\n' + plan.preference : '')
}

function freshInputs(values, count) {
  validateRoutineInputs(values, count)
  if (!values.every((value) => !!value.trim())) fail('Supply fresh text for every routine field.')
  return values.slice()
}

function approvedPlan(plan, count) {
  if (
    !exact(plan, ['instructions', 'preference', 'inputs', 'account']) ||
    !text(plan.instructions, 2000) ||
    !plan.instructions.trim() ||
    !text(plan.preference, 2000) ||
    (plan.preference && !plan.preference.trim()) ||
    instructions(plan).length > 2000 ||
    (plan.account !== '' && (typeof plan.account !== 'string' || !accountPattern.test(plan.account)))
  )
    fail('Check the approved instructions, preference and Codex account.')
  return {
    instructions: plan.instructions,
    preference: plan.preference,
    inputs: freshInputs(plan.inputs, count),
    account: plan.account,
  }
}

function transaction(db, run) {
  db.exec('BEGIN IMMEDIATE')
  try {
    const result = run()
    db.exec('COMMIT')
    return result
  } catch (error) {
    db.exec('ROLLBACK')
    throw error
  }
}

function weeklyAfter(anchor, after) {
  // Advance from the approved local time, not from the last execution or a
  // fixed UTC interval. Repeating from the anchor also avoids DST drift.
  const original = new Date(anchor)
  let weeks = Math.max(1, Math.floor((after - anchor) / week))
  const next = new Date(anchor)
  do {
    next.setTime(anchor)
    next.setDate(original.getDate() + 7 * weeks++)
  } while (next.getTime() <= after)
  return Number.isFinite(next.getTime()) ? next.getTime() : null
}

function validOutput(value) {
  return (
    exact(value, ['title', 'output']) &&
    text(value.title, 160) &&
    !!value.title.trim() &&
    !/[\p{Cc}\p{Bidi_Control}]/u.test(value.title) &&
    text(value.output, 16000) &&
    !!value.output.trim()
  )
}

function initialize(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS desk_routine_jobs (
      id TEXT PRIMARY KEY NOT NULL,
      space TEXT NOT NULL REFERENCES desk_routines(space) ON DELETE CASCADE,
      review_id TEXT,
      revision INTEGER NOT NULL,
      generation INTEGER NOT NULL DEFAULT 1 CHECK(generation >= 1),
      mode TEXT NOT NULL CHECK(mode IN ('once','schedule')),
      anchor_at INTEGER,
      due_at INTEGER,
      status TEXT NOT NULL CHECK(status IN (
        'scheduled','paused','disabled','needs-input','running','complete','failed','cancelled'
      )),
      plan TEXT NOT NULL,
      retry_now INTEGER NOT NULL DEFAULT 0,
      active_run TEXT,
      owner TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS desk_routine_jobs_space ON desk_routine_jobs(space);
    CREATE TABLE IF NOT EXISTS desk_routine_runs (
      id TEXT PRIMARY KEY NOT NULL,
      job TEXT NOT NULL REFERENCES desk_routine_jobs(id) ON DELETE CASCADE,
      at INTEGER NOT NULL,
      status TEXT NOT NULL CHECK(status IN ('running','complete','failed','cancelled')),
      title TEXT NOT NULL DEFAULT '',
      output TEXT NOT NULL DEFAULT '',
      error TEXT NOT NULL DEFAULT ''
    );
    CREATE INDEX IF NOT EXISTS desk_routine_runs_job ON desk_routine_runs(job);
    CREATE TABLE IF NOT EXISTS desk_routine_report_reviews (
      run TEXT PRIMARY KEY NOT NULL REFERENCES desk_routine_runs(id) ON DELETE CASCADE,
      decision TEXT NOT NULL CHECK(decision IN ('accepted','declined','pending')),
      version INTEGER NOT NULL CHECK(version > 0)
    ) WITHOUT ROWID;
  `)
  const columns = db.prepare('PRAGMA table_info(desk_routine_jobs)').all()
  if (!columns.some(({ name }) => name === 'generation'))
    db.exec(
      'ALTER TABLE desk_routine_jobs ADD COLUMN generation INTEGER NOT NULL DEFAULT 1 CHECK(generation >= 1)',
    )
  // Each reopened copy shares a review ID, but only the approving window
  // owns the job ID for replaying its receipt. Legacy jobs have no review ID.
  if (!columns.some(({ name }) => name === 'review_id'))
    db.exec('ALTER TABLE desk_routine_jobs ADD COLUMN review_id TEXT')
  db.exec('CREATE UNIQUE INDEX IF NOT EXISTS desk_routine_review ON desk_routine_jobs(space,review_id)')
}

export function routineJobs(db, askRoutine, connected) {
  const existing = schedulers.get(db)
  if (existing) return existing
  routineSpaces(db)
  transaction(db, () => initialize(db))
  const active = new Map()
  const completions = new Map()
  let stopped = false
  const rowForId = db.prepare('SELECT * FROM desk_routine_jobs WHERE id=?')
  const rowForRun = db.prepare("SELECT * FROM desk_routine_jobs WHERE active_run=? AND status='running'")
  const rowsForSpace = db.prepare('SELECT * FROM desk_routine_jobs WHERE space=? ORDER BY rowid DESC')
  const savedRevision = db.prepare(`
    SELECT COALESCE((SELECT MAX(revision) FROM desk_routine_versions WHERE space=r.space), 1) AS revision
    FROM desk_routines r WHERE r.space=?
  `)
  const runsForJob = db.prepare(`
    SELECT r.id, r.at, r.status, r.title, r.output, r.error, v.decision, v.version
    FROM desk_routine_runs r LEFT JOIN desk_routine_report_reviews v ON v.run=r.id
    WHERE r.job=? ORDER BY r.rowid DESC
  `)
  const save = db.prepare(`
    UPDATE desk_routine_jobs SET status=?, due_at=?, plan=?, retry_now=?, active_run=?, owner=?,
      generation=generation+1 WHERE id=? AND generation=?
  `)
  const insertRun = db.prepare('INSERT INTO desk_routine_runs(id,job,at,status,error) VALUES(?,?,?,?,?)')
  const finishRun = db.prepare(`
    UPDATE desk_routine_runs SET status=?, title=?, output=?, error=? WHERE id=? AND status='running'
  `)
  const loginHold = db.prepare('SELECT 1 FROM codex_login_holds WHERE account=?')

  function version(space, expected) {
    const current = routineStore(db, { action: 'inspect', space }).versions[0]
    if (current.revision !== expected) fail(changed, 409)
    return current
  }

  function update(
    row,
    status,
    { dueAt = row.due_at, plan = JSON.parse(row.plan), retryNow = !!row.retry_now, activeRun = null } = {},
  ) {
    if (!Number.isSafeInteger(row.generation + 1)) fail('Approve a new automation to continue.', 409)
    const result = save.run(
      status,
      dueAt,
      JSON.stringify(plan),
      Number(retryNow),
      activeRun,
      processOwner,
      row.id,
      row.generation,
    )
    if (result.changes !== 1) fail(staleJob, 409)
  }

  function cleared(row) {
    return { ...JSON.parse(row.plan), inputs: [] }
  }

  function nextDue(row, now) {
    if (row.mode === 'once') return null
    return row.due_at > now ? row.due_at : weeklyAfter(row.anchor_at, now)
  }

  function recordFailure(row, error, now) {
    if (row.active_run) finishRun.run('failed', '', '', error, row.active_run)
    else insertRun.run(randomUUID(), row.id, now, 'failed', error)
    update(row, 'failed', { dueAt: nextDue(row, now), plan: cleared(row), retryNow: false })
  }

  // A profile's prior login cannot be confirmed across process restarts.
  // Preserve the schedule and history, but require new inputs and consent.
  const startup = Date.now()
  transaction(db, () => {
    const previous = db
      .prepare(
        `
      SELECT * FROM desk_routine_jobs WHERE owner<>? AND status IN (
        'running','scheduled','paused','needs-input','failed'
      )
    `,
      )
      .all(processOwner)
    for (const row of previous) {
      if (row.status === 'running') recordFailure(row, interrupted, startup)
      else if (row.status === 'scheduled' && (row.mode === 'once' || row.retry_now || row.due_at <= startup))
        recordFailure(row, missed, startup)
      else
        update(row, row.status === 'scheduled' ? 'needs-input' : row.status, {
          plan: cleared(row),
          // A retry approved before restart cannot use next week’s inputs.
          retryNow: false,
        })
    }
  })

  function list(space) {
    requireSpace(space)
    return rowsForSpace.all(space).map((row) => ({
      id: row.id,
      ...(row.review_id && { reviewId: row.review_id }),
      revision: row.revision,
      generation: row.generation,
      plan: JSON.parse(row.plan),
      dueAt: row.due_at,
      status: row.status,
      runs: runsForJob
        .all(row.id)
        .map(({ decision, version, ...run }) =>
          version === null ? run : { ...run, review: { decision, version } },
        ),
    }))
  }

  // Check the selected profile before accepting fresh data. The account
  // can disconnect between the last UI snapshot and this synchronous write.
  // Reading a prior receipt remains possible even when the provider is down.
  function requireConnection(plan) {
    const account = plan.account || 'default'
    if (connected && (!connected(account) || loginHold.get(account)))
      fail('Reconnect the approved Codex account and try again. Your inputs have not been submitted.', 409)
  }

  function create(space, body, prior) {
    const { action, id, revision, dueAt } = body
    if (!Number.isSafeInteger(revision) || revision < 1) fail('Choose the current routine revision.')
    if (action === 'once' ? dueAt !== null : !Number.isSafeInteger(dueAt) || dueAt < 1 || dueAt > dateLimit)
      fail('Choose a valid next date and time for the weekly automation.')
    const current = version(space, revision)
    const plan = approvedPlan(body.plan, current.routine.fields.length)
    if (prior) {
      const approved = JSON.parse(prior.plan)
      if (
        prior.review_id !== (body.reviewId ?? null) ||
        prior.mode !== action ||
        prior.revision !== revision ||
        prior.anchor_at !== dueAt ||
        approved.instructions !== plan.instructions ||
        approved.preference !== plan.preference ||
        approved.account !== plan.account
      )
        fail('This approval already belongs to an automation. Approve a new plan to make changes.', 409)
      // A replay cannot replace or restore any input values, including values
      // already consumed by an earlier attempt.
      return
    }
    if (dueAt !== null && dueAt < Date.now()) fail('Choose a next run time in the future.')
    requireConnection(plan)
    const created = db
      .prepare(
        `
      INSERT INTO desk_routine_jobs(id,space,review_id,revision,mode,anchor_at,due_at,status,plan,owner)
      VALUES(?,?,?,?,?,?,?,'scheduled',?,?)
      ON CONFLICT(space,review_id) DO NOTHING
    `,
      )
      .run(
        id,
        space,
        body.reviewId ?? null,
        revision,
        action,
        dueAt,
        dueAt,
        JSON.stringify(plan),
        processOwner,
      )
    if (!created.changes)
      fail('This review was already approved. Check run history before starting a separate review.', 409)
  }

  function stopRun(row, status) {
    if (status === 'cancelled' && row.mode === 'schedule') {
      if (row.status !== 'running' || !row.active_run)
        fail('There is no active run to cancel. Disable the schedule to stop future runs.', 409)
      finishRun.run('cancelled', '', '', cancelled, row.active_run)
      update(row, 'needs-input', {
        dueAt: nextDue(row, Date.now()),
        plan: cleared(row),
        retryNow: false,
      })
      return
    }
    if (row.active_run) finishRun.run('cancelled', '', '', cancelled, row.active_run)
    const paused = status === 'paused'
    update(row, status, {
      dueAt: paused ? row.due_at : null,
      plan: paused && row.status !== 'running' ? JSON.parse(row.plan) : cleared(row),
      retryNow: paused && !!row.retry_now,
    })
  }

  function reviewReport(space, { id, runId, expected, decision }) {
    if (
      typeof runId !== 'string' ||
      !uuid.test(runId) ||
      !Number.isSafeInteger(expected) ||
      expected < 0 ||
      !Number.isSafeInteger(expected + 1) ||
      !['accepted', 'declined', 'pending'].includes(decision)
    )
      fail('Check the report, review version and decision.')

    transaction(db, () => {
      const current = db
        .prepare(
          `
        SELECT COALESCE(v.decision, 'pending') AS decision, COALESCE(v.version, 0) AS version
        FROM desk_routine_runs r JOIN desk_routine_jobs j ON j.id=r.job
        LEFT JOIN desk_routine_report_reviews v ON v.run=r.id
        WHERE j.space=? AND j.id=? AND r.id=? AND r.status='complete'
      `,
        )
        .get(space, id, runId)
      if (!current) fail('This completed report is unavailable in this workspace.', 409)
      // Only the most recent decision can be replayed. Undo keeps a new
      // version so an older window cannot decide again against stale state.
      if (current.version === expected + 1 && current.decision === decision) return
      if (current.version !== expected)
        fail(
          current.decision === 'pending'
            ? 'The review changed. Check the report again before deciding.'
            : 'This report was already ' + current.decision + '. Undo the decision to change it.',
          409,
        )
      if (current.decision === 'pending' && decision === 'pending') fail('There is no decision to undo.', 409)
      if (current.decision !== 'pending' && decision !== 'pending')
        fail('Undo the current decision before reviewing again.', 409)
      db.prepare(
        `
        INSERT INTO desk_routine_report_reviews(run, decision, version) VALUES (?, ?, ?)
        ON CONFLICT(run) DO UPDATE SET decision=excluded.decision, version=excluded.version
      `,
      ).run(runId, decision, expected + 1)
    })
  }

  function act(space, body) {
    requireSpace(space)
    const action = body?.action
    const creating = action === 'once' || action === 'schedule'
    const reviewed = creating && Object.hasOwn(body, 'reviewId')
    if (
      typeof action !== 'string' ||
      !Object.hasOwn(commands, action) ||
      !exact(body, reviewed ? [...commands[action], 'reviewId'] : commands[action]) ||
      (reviewed && (typeof body.reviewId !== 'string' || !uuid.test(body.reviewId))) ||
      typeof body.id !== 'string' ||
      !uuid.test(body.id) ||
      (!creating &&
        action !== 'review-report' &&
        (!Number.isSafeInteger(body.generation) || body.generation < 1))
    )
      fail('Check the automation action and ID.')
    if (stopped) fail('Relay is shutting down. Reopen it to manage automations.', 409)
    if (action === 'review-report') return reviewReport(space, body)
    const row = rowForId.get(body.id)
    if (row && row.space !== space) fail('This automation is unavailable in this workspace.', 409)
    if (creating) return create(space, body, row)
    if (!row) fail('This automation is unavailable in this workspace.', 409)
    if (body.generation !== row.generation) fail(staleJob, 409)

    const { status } = row
    if (action === 'pause' || action === 'disable' || action === 'cancel') {
      const target = { pause: 'paused', disable: 'disabled', cancel: 'cancelled' }[action]
      if (status === target) return
      if (
        status === 'disabled' ||
        status === 'cancelled' ||
        status === 'complete' ||
        (action === 'pause' && status === 'failed')
      )
        fail('This automation is no longer active.', 409)
      transaction(db, () => stopRun(row, target))
      active.get(row.active_run)?.abort()
      completions.delete(row.active_run)
      return
    }

    const current = version(space, row.revision)
    const plan = JSON.parse(row.plan)
    const now = Date.now()
    const dueAt = nextDue(row, now)
    if (action === 'resume') {
      if (status !== 'paused') fail('Only a paused automation can be resumed.', 409)
      if (row.mode === 'schedule' && row.due_at <= now && !row.retry_now) plan.inputs = []
      if (plan.inputs.length) requireConnection(plan)
      update(row, plan.inputs.length ? 'scheduled' : 'needs-input', { dueAt, plan })
    } else if (action === 'retry') {
      if (status !== 'failed') fail('Only a failed automation can be retried.', 409)
      if (plan.inputs.length) requireConnection(plan)
      update(row, plan.inputs.length ? 'scheduled' : 'needs-input', { dueAt, plan, retryNow: true })
    } else {
      if (!['needs-input', 'failed', 'paused'].includes(status))
        fail('This automation is no longer waiting for inputs.', 409)
      if (plan.inputs.length) fail('Fresh inputs are already approved for this automation.', 409)
      if (row.mode === 'schedule' && status !== 'failed' && !row.retry_now && row.due_at <= now)
        fail('The scheduled time passed. Refresh and review the next run before supplying inputs.', 409)
      plan.inputs = freshInputs(body.inputs, current.routine.fields.length)
      requireConnection(plan)
      update(row, status === 'needs-input' ? 'scheduled' : status, { dueAt, plan })
    }
  }

  function claim(row, current) {
    return transaction(db, () => {
      const now = Date.now()
      const latest = rowForId.get(row.id)
      if (latest?.status !== 'scheduled' || latest.generation !== row.generation) return
      if (!current || savedRevision.get(latest.space)?.revision !== latest.revision) {
        recordFailure(latest, changed, now)
        return
      }
      if (latest.mode === 'schedule' && !latest.retry_now) {
        if (now < latest.due_at) return
        if (now - latest.due_at >= grace) {
          recordFailure(latest, missed, now)
          return
        }
      }
      const plan = JSON.parse(latest.plan)
      if (loginHold.get(plan.account || 'default')) {
        recordFailure(latest, heldLogin, now)
        return
      }
      try {
        freshInputs(plan.inputs, current.routine.fields.length)
      } catch {
        update(latest, 'needs-input', { plan: cleared(latest), dueAt: nextDue(latest, now) })
        return
      }
      const run = randomUUID()
      insertRun.run(run, row.id, now, 'running', '')
      // Consume the slot with its inputs. A clock adjustment while drafting
      // must not reopen this occurrence on completion, cancellation or restart.
      update(latest, 'running', {
        dueAt: nextDue(latest, now),
        plan: cleared(latest),
        retryNow: false,
        activeRun: run,
      })
      return { run, plan, space: latest.space }
    })
  }

  function persistCompletion(run, result, retry = false) {
    try {
      transaction(db, () => {
        const latest = rowForRun.get(run)
        if (!latest) return
        const now = Date.now()
        if (savedRevision.get(latest.space)?.revision !== latest.revision) {
          recordFailure(latest, changed, now)
          return
        }
        if (loginHold.get(JSON.parse(latest.plan).account || 'default')) {
          recordFailure(latest, heldLogin, now)
          return
        }
        if (!validOutput(result)) {
          recordFailure(
            latest,
            'Could not draft with the approved Codex connection. Supply fresh inputs and retry.',
            now,
          )
          return
        }
        finishRun.run('complete', result.title, result.output, '', run)
        update(latest, latest.mode === 'once' ? 'complete' : 'needs-input', { dueAt: nextDue(latest, now) })
      })
    } catch (error) {
      if (!retry) throw error
      transaction(db, () => {
        const latest = rowForRun.get(run)
        if (latest) recordFailure(latest, lostResult, Date.now())
      })
    }
    completions.delete(run)
  }

  async function execute(current, { run, plan, space }) {
    const controller = new AbortController()
    active.set(run, controller)
    try {
      let result
      try {
        result = await askRoutine(
          {
            mode: 'draft',
            routine: {
              name: 'Routine report',
              fields: current.routine.fields,
              instructions: instructions(plan),
            },
            inputs: plan.inputs,
            ...(plan.account ? { account: plan.account } : {}),
          },
          controller.signal,
          space,
        )
      } catch {
        // Provider failures can contain transport or input data. Only the
        // reviewable draft and a local, bounded status belong in run history.
      }
      if (stopped || controller.signal.aborted) return
      // A storage error can roll back this receipt after the provider already
      // returned. Retry the write on the next tick without dispatching again.
      completions.set(run, result)
      persistCompletion(run, result)
    } finally {
      active.delete(run)
    }
  }

  async function tick() {
    if (stopped) return
    for (const [run, result] of completions) persistCompletion(run, result, true)
    const orphaned = db
      .prepare("SELECT * FROM desk_routine_jobs WHERE status='running' AND owner=?")
      .all(processOwner)
    for (const row of orphaned)
      if (!active.has(row.active_run)) transaction(db, () => recordFailure(row, lostResult, Date.now()))
    const waiting = db
      .prepare(
        `
      SELECT * FROM desk_routine_jobs WHERE status IN ('scheduled','needs-input') ORDER BY rowid
    `,
      )
      .all()
    const running = []
    try {
      for (const candidate of waiting) {
        if (stopped) break
        const row = rowForId.get(candidate.id)
        if (!row || !['scheduled', 'needs-input'].includes(row.status)) continue
        // An earlier dispatch may have taken time or crossed a clock change.
        // Don't retire a slot still awaiting its inputs based on the batch start.
        const now = Date.now()
        const ready = row.mode === 'once' || row.retry_now || (row.due_at !== null && row.due_at <= now)
        if (savedRevision.get(row.space)?.revision !== row.revision) {
          transaction(db, () => recordFailure(row, changed, now))
        } else if (row.status === 'needs-input') {
          if (!row.retry_now && row.mode === 'schedule' && row.due_at !== null && row.due_at <= now)
            update(row, 'needs-input', { dueAt: nextDue(row, now) })
        } else if (ready) {
          let current
          try {
            current = version(row.space, row.revision)
          } catch (error) {
            if (error.status !== 400 && error.status !== 409) throw error
          }
          const claimed = claim(row, current)
          if (claimed) running.push(execute(current, claimed))
        }
      }
    } finally {
      await Promise.all(running)
    }
  }

  function stop() {
    if (stopped) return
    stopped = true
    schedulers.delete(db)
    const runs = new Set([...active.keys(), ...completions.keys()])
    try {
      if (runs.size)
        transaction(db, () => {
          const now = Date.now()
          for (const run of runs) {
            const row = rowForRun.get(run)
            if (row) recordFailure(row, interrupted, now)
          }
        })
    } finally {
      for (const controller of active.values()) controller.abort()
      active.clear()
      completions.clear()
    }
  }

  const scheduler = { list, act, tick, stop }
  schedulers.set(db, scheduler)
  return scheduler
}
