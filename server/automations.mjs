import { routineStore } from './routine-store.mjs'
import { learningState, changeLearning } from './routine-learning.mjs'
import { suggestRoutine } from './routine-patterns.mjs'
import { routineJobs } from './routine-jobs.mjs'

const fields = {
  inspect: [],
  example: ['id'],
  'review-report': ['id', 'runId', 'expected', 'decision'],
  learning: ['enabled'],
  correct: ['id', 'correction', 'expected'],
  forget: ['id'],
  dismiss: ['id'],
  once: ['id', 'revision', 'plan', 'dueAt'],
  schedule: ['id', 'revision', 'plan', 'dueAt'],
  pause: ['id', 'generation'],
  disable: ['id', 'generation'],
  resume: ['id', 'generation'],
  cancel: ['id', 'generation'],
  retry: ['id', 'generation'],
  supply: ['id', 'generation', 'inputs'],
}

function fail(message, status = 400) {
  throw Object.assign(new Error(message), { status })
}

export function automations(db, askRoutine, connected) {
  const jobs = routineJobs(db, askRoutine, connected)
  db.exec(`CREATE TABLE IF NOT EXISTS routine_dismissals (
    space TEXT NOT NULL, pattern TEXT NOT NULL, PRIMARY KEY(space,pattern)
  )`)
  const dismissed = db.prepare('SELECT 1 FROM routine_dismissals WHERE space=? AND pattern=?')
  const dismiss = db.prepare('INSERT OR IGNORE INTO routine_dismissals(space,pattern) VALUES (?,?)')
  const forget = db.prepare('DELETE FROM routine_dismissals WHERE space=?')
  let interval
  let stopped = false

  function suggestion(space, { versions, entries }, learning) {
    if (!learning.enabled) return null
    return suggestRoutine(versions[0], entries, learning, (id) => dismissed.get(space, id))
  }

  // Learning is optional. Failure to compute a hint must not turn a successful
  // save into a failed receipt, or include examples in a routine response.
  function hint(space, snapshot) {
    try {
      const learning = learningState(db, space)
      if (
        learning.enabled &&
        learning.observations.length >= 2 &&
        suggestion(space, snapshot ?? routineStore(db, { space, action: 'inspect' }), learning)
      )
        return true
    } catch {}
    return undefined
  }

  function runDue() {
    if (stopped) return
    void jobs.tick().catch(() => console.warn('Could not check scheduled reports. Relay will try again.'))
  }

  function request(body) {
    if (!body || typeof body !== 'object' || Array.isArray(body)) fail('Choose a routine automation.')
    const { space, ...change } = body
    const { action } = change
    const reviewed = (action === 'once' || action === 'schedule') && Object.hasOwn(change, 'reviewId')
    if (
      typeof action !== 'string' ||
      !Object.hasOwn(fields, action) ||
      Object.keys(change).length !== fields[action].length + 1 + Number(reviewed) ||
      !fields[action].every((key) => Object.hasOwn(change, key))
    )
      fail('Check the automation request.')
    const snapshot = routineStore(db, { action: 'inspect', space })
    if (action === 'example') {
      // Only reveal the requested saved example while it still belongs to
      // this workspace's learning history. Use the labels in force at save.
      const entry = snapshot.entries.find((row) => row.id === change.id)
      const version = snapshot.versions.find((row) => row.revision === entry?.revision)
      if (!entry || !version || !learningState(db, space).observations.some((row) => row.id === entry.id))
        fail('This example is no longer available.', 404)
      return {
        id: entry.id,
        revision: entry.revision,
        fields: version.routine.fields,
        inputs: entry.inputs,
        output: entry.output,
      }
    }
    if (action === 'dismiss') {
      const current = suggestion(space, snapshot, learningState(db, space))
      if (!current || current.id !== change.id)
        fail('The suggestion changed. Review the latest examples.', 409)
      dismiss.run(space, current.id)
    } else if (['learning', 'forget', 'correct'].includes(action)) {
      changeLearning(db, space, change)
      if (action === 'forget' && change.id === '*') forget.run(space)
    } else if (action !== 'inspect') {
      jobs.act(space, change)
      if (action !== 'review-report') runDue()
    }
    const learning = learningState(db, space)
    return { learning, suggestion: suggestion(space, snapshot, learning), jobs: jobs.list(space) }
  }

  return {
    request,
    hint,
    start() {
      if (stopped || interval) return
      interval = setInterval(runDue, 10_000)
      interval.unref()
      runDue()
    },
    stop() {
      stopped = true
      clearInterval(interval)
      jobs.stop()
    },
  }
}
