import { createHash, randomUUID } from 'node:crypto'

function check(ok, message) {
  if (!ok) throw new Error(message)
}

function identifier(value, label) {
  check(typeof value === 'string' && /^[A-Za-z0-9_-]{1,80}$/.test(value), 'Invalid ' + label + ' ID')
  return value
}

function text(value, label, optional = false) {
  if (optional && value === undefined) return ''
  check(
    typeof value === 'string' && (optional || value.trim()),
    label + ' must be ' + (optional ? 'text' : 'nonempty text'),
  )
  return value.trim()
}

function references(values, label) {
  check(Array.isArray(values), label + ' must be a list of step IDs')
  check(values.length < 50, label + ' cannot contain more than 49 steps')
  const keys = Array.from(values, (key) => identifier(key, 'dependency'))
  check(new Set(keys).size === keys.length, 'Duplicate ' + label)
  return keys
}

function readStep(step, index) {
  const label = 'Step ' + (index + 1)
  check(step && typeof step === 'object' && !Array.isArray(step), label + ' must be an object')
  const deps = references(step.deps, label + ' dependencies')
  const codeDeps = references(step.codeDeps === undefined ? [] : step.codeDeps, label + ' code dependencies')
  check(
    codeDeps.every((id) => deps.includes(id)),
    label + ' code dependencies must be prerequisites',
  )
  check(step.review === undefined || typeof step.review === 'boolean', label + ' review must be a boolean')
  return {
    id: identifier(step.id, 'step'),
    title: text(step.title, label + ' goal'),
    worker: text(step.worker, label + ' owner'),
    context: text(step.context, label + ' context', true),
    files: text(step.files, label + ' file scope', true),
    expected: text(step.expected, label + ' success criteria', true),
    review: step.review,
    deps,
    codeDeps,
  }
}

function dependencyOrder(steps) {
  const pending = new Map(steps.map((s) => [s.id, s]))
  check(pending.size === steps.length, 'Duplicate step ID')
  for (const step of steps) {
    check(
      step.deps.every((key) => pending.has(key)),
      'Unknown dependency for “' + step.title + '”',
    )
  }
  const order = []
  while (pending.size) {
    const next = steps.find((s) => pending.has(s.id) && s.deps.every((key) => !pending.has(key)))
    check(next, 'Mission steps cannot have circular dependencies')
    pending.delete(next.id)
    order.push(next)
  }
  return order
}

// Keep createTask's validation and defaults, but isolate its immediate log and pump.
// Only steps in this batch can be prerequisites, so no existing tasks are needed.
function stage(p, mission, order, coordinator) {
  const draft = { ...p, tasks: [] }
  const events = []
  const batch = {
    createTask: coordinator.createTask,
    pick(project, worker) {
      // pick accepts names too. Never let a name shadow a saved worker ID.
      const workers = project.workers.filter((w) => w.id === worker)
      return coordinator.pick({ ...project, workers }, worker)
    },
    log(_project, worker, kind, text, ref, detail) {
      events.push({ id: randomUUID(), at: Date.now(), worker, kind, text, ref, detail })
    },
    pump() {},
  }
  const tasksByStep = new Map(mission.steps.map((s) => [s.id, s.task]))
  const taskId = (id) => tasksByStep.get(id)
  for (const step of order) {
    batch.createTask(draft, {
      ...step,
      key: taskId(step.id),
      context: ['Mission: ' + mission.goal, step.context].filter(Boolean).join('\n\n'),
      deps: step.deps.map(taskId),
      codeDeps: step.codeDeps.map(taskId),
    })
    Object.assign(draft.tasks.at(-1), { mission: mission.id, step: step.id })
  }
  batch.log(draft, null, 'mission', 'Launched mission “' + mission.goal + '”', mission.id)
  return { tasks: draft.tasks, events }
}

export function launchMission(p, a, coordinator) {
  const id = identifier(a?.missionId, 'mission')
  const goal = text(a.goal, 'Mission goal')
  check(goal.length <= 4000, 'Mission goal must be 4000 characters or fewer')
  const { turnLimit = 0 } = a
  check(
    Number.isSafeInteger(turnLimit) && turnLimit >= 0 && turnLimit <= 1_000_000,
    'Mission turn limit must be a whole number from 0 to 1,000,000',
  )
  check(Array.isArray(a.steps) && a.steps.length >= 1 && a.steps.length <= 50, 'Choose 1 to 50 mission steps')
  const steps = Array.from(a.steps, readStep)
  const order = dependencyOrder(steps)

  // Omit unlimited caps to keep pre-limit digests valid. Retries compare the
  // original launch plan even if Usage has since increased the live limit.
  const limit = turnLimit ? { turnLimit } : {}
  const digest = createHash('sha256')
    .update(JSON.stringify({ goal, steps, ...limit }))
    .digest('hex')
  const prior = p.missions?.find((m) => m.id === id)
  if (prior) {
    check(prior.digest === digest, 'This mission ID has already been used for a different plan')
    return id
  }
  const mission = {
    id,
    goal,
    ...limit,
    digest,
    at: Date.now(),
    steps: steps.map((s) => ({ id: s.id, task: 'mission:' + id + ':' + s.id })),
  }
  const keys = new Set(mission.steps.map((s) => s.task))
  check(!p.tasks.some((t) => keys.has(t.id)), 'A mission task already exists')
  const { tasks, events } = stage(p, mission, order, coordinator)

  // save schedules and prepends events before committing its SQLite transaction.
  const before = { ...p }
  const originals = p.tasks.map((t) => ({ ...t }))
  p.tasks = [...p.tasks, ...tasks]
  p.missions = [mission, ...(p.missions || [])]
  p.events = [...p.events]
  try {
    coordinator.save(p, ...events)
  } catch (error) {
    Object.assign(p, before)
    if (!Object.hasOwn(before, 'missions')) delete p.missions
    p.tasks.forEach((t, i) => Object.assign(t, originals[i]))
    throw error
  }
  coordinator.pump(p)
  return id
}
