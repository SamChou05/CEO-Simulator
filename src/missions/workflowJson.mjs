/** @typedef {import('./plan').Workflow} Workflow */
export const maxWorkflowBytes = 1024 * 1024

// Portable copies must not silently strip reviewed decision requirements.
/** @param {Workflow} workflow */
export function hasDecisionFields(workflow) {
  return 'decisionRefs' in workflow || workflow.steps.some((step) => step?.decisionRefs !== undefined)
}

// Only the workflow travels. Stage names are local to this document, and owner
// labels are hints for a human to match against the destination project.
/**
 * @param {Workflow} plan
 * @param {ReadonlyArray<{id: string, name: string}>} workers
 * @param {readonly string[]} [ownerHints]
 * @returns {string}
 */
export function serializeWorkflow(plan, workers, ownerHints) {
  if (hasDecisionFields(plan)) throw new Error('Remove required decisions before exporting workflow JSON.')
  const ids = new Map(plan.steps.map((s, i) => [s.id, 'stage-' + (i + 1)]))
  const localId = (id) => ids.get(id)
  const steps = plan.steps.map((s, i) => ({
    id: localId(s.id),
    title: s.title,
    owner: ownerHints?.[i] ?? workers.find((worker) => worker.id === s.worker)?.name ?? '',
    context: s.context,
    expected: s.expected,
    files: s.files,
    review: s.review,
    deps: s.deps.map(localId),
    codeDeps: s.codeDeps.map(localId),
  }))
  return JSON.stringify({ version: 1, goal: plan.goal, steps }, null, 2)
}

function fail(message, offset = undefined) {
  throw Object.assign(new Error(message), { offset })
}

// JSON.parse silently keeps the last occurrence of a key. Once syntax is
// known valid, index field offsets for the workflow and each stage in order.
function keyOffsets(text) {
  let depth = 0
  const objects = []
  for (const match of text.matchAll(/"(?:[^"\\]|\\.)*"(\s*:)?|[{}]/g)) {
    if (match[0] === '{') {
      depth++
      if (depth > 2) continue // Stage fields cannot contain objects.
      if (objects.length > 50) fail('Workflow steps can contain at most 50 stages.', match.index)
      objects.push(new Map())
    } else if (match[0] === '}') depth--
    else if (match[1] && depth <= 2) {
      const key = JSON.parse(match[0].slice(0, -match[1].length))
      const keys = depth === 1 ? objects[0] : objects.at(-1)
      if (keys.has(key)) fail('Remove the duplicate field “' + key.slice(0, 80) + '”.', match.index)
      keys.set(key, match.index)
    }
  }
  return objects
}

function fields(value, where, allowed, positions) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) fail(where + ' must be a JSON object.')
  const extra = Object.keys(value).find((key) => !allowed.includes(key))
  if (extra !== undefined)
    fail(where + ' has an unknown field “' + extra.slice(0, 80) + '”. Remove it.', positions.get(extra))
  return (key) => (reason) =>
    fail(where + ' ' + key + ' ' + reason, positions.get(key) ?? positions.get('id'))
}

function string(value, error, required = false) {
  if (!required && value === undefined) return ''
  if (typeof value !== 'string' || (required && !value.trim()))
    error('must be ' + (required ? 'nonempty ' : '') + 'text.')
  return value
}

function identifier(value, error) {
  if (typeof value !== 'string' || !/^[A-Za-z0-9_-]{1,80}$/.test(value))
    error('must use 1–80 letters (A–Z, a–z), digits, hyphens or underscores for each ID.')
}

function references(values, error) {
  if (!Array.isArray(values)) error('must be an array of stage IDs. Use [] for none.')
  if (values.length > 49) error('can contain at most 49 stage IDs.')
  const seen = new Set()
  for (const id of values) {
    identifier(id, error)
    if (seen.has(id)) error('contains duplicate ID “' + id + '”. Keep one reference.')
    seen.add(id)
  }
  return values
}

function checkGraph(steps, positions) {
  const indices = new Map()
  steps.forEach(({ id }, i) => {
    if (indices.has(id))
      fail(
        `Stage ${i + 1} has duplicate id “${id}”. Choose a different id from stage ${indices.get(id) + 1}.`,
        positions[i + 1].get('id'),
      )
    indices.set(id, i)
  })
  const path = []
  const done = new Set()
  function visit({ id, deps }) {
    if (done.has(id)) return
    path.push(id)
    const number = indices.get(id) + 1
    const error = (reason) => fail('Stage ' + number + ' deps ' + reason, positions[number].get('deps'))
    for (const dep of deps) {
      if (!indices.has(dep)) error('refers to unknown stage “' + dep + '”. Check the stage IDs.')
      const start = path.indexOf(dep)
      if (start >= 0) {
        const cycle = (path.length - start > 4 ? [dep, '…', id, dep] : [...path.slice(start), dep]).join(
          ' → ',
        )
        error('creates a cycle (' + cycle + '). Remove “' + dep + '” from this list.')
      }
      visit(steps[indices.get(dep)])
    }
    path.pop()
    done.add(id)
  }
  steps.forEach(visit)
}

/**
 * Validate the document without assigning agents or allocating run IDs.
 * @param {string} text
 * @param {{demo?: boolean, defaultReview?: boolean}} [options]
 * @returns {{workflow: Workflow, owners: string[]}}
 */
export function parseWorkflow(text, { demo = false, defaultReview = false } = {}) {
  if (typeof text !== 'string' || !text.trim()) fail('Enter a workflow JSON document.')
  if (text.length > maxWorkflowBytes || new TextEncoder().encode(text).length > maxWorkflowBytes)
    fail('Workflow JSON exceeds 1 MiB. Shorten the text or remove stages.')
  let doc
  try {
    doc = JSON.parse(text)
  } catch (error) {
    const position = /position (\d+)/.exec(error.message)
    const location = /line \d+ column \d+/.exec(error.message)
    const where = location ? ' at ' + location[0] : ''
    fail(
      'Invalid JSON' + where + '. Check quotes, commas and closing brackets.',
      position ? Number(position[1]) : undefined,
    )
  }
  const positions = keyOffsets(text)
  const top = fields(doc, 'Workflow', ['version', 'goal', 'steps'], positions[0])
  if (doc.version !== 1) top('version')('must be the number 1.')
  const goal = string(doc.goal, top('goal'), true)
  if (goal.length > 4000) top('goal')('must be 4000 characters or fewer.')
  if (!Array.isArray(doc.steps) || !doc.steps.length || doc.steps.length > 50)
    top('steps')('must be an array of 1–50 stages.')
  const owners = []
  const steps = doc.steps.map((s, i) => {
    const field = fields(
      s,
      'Stage ' + (i + 1),
      ['id', 'title', 'owner', 'context', 'expected', 'files', 'review', 'deps', 'codeDeps'],
      positions[i + 1],
    )
    identifier(s.id, field('id'))
    owners.push(string(s.owner, field('owner')))
    const review = s.review === undefined ? defaultReview : s.review
    if (typeof review !== 'boolean') field('review')('must be true or false.')
    const deps = references(s.deps, field('deps'))
    const codeDeps = references(s.codeDeps === undefined ? [] : s.codeDeps, field('codeDeps'))
    if (codeDeps.length && demo) field('codeDeps')('must be [] for demo projects.')
    for (const id of codeDeps) if (!deps.includes(id)) field('codeDeps')('requires “' + id + '” in deps too.')
    return {
      id: s.id,
      title: string(s.title, field('title'), true),
      worker: '',
      context: string(s.context, field('context')),
      expected: string(s.expected, field('expected')),
      files: string(s.files, field('files')),
      review,
      deps,
      codeDeps,
    }
  })
  checkGraph(steps, positions)
  return { workflow: { goal, steps }, owners }
}
