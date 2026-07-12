import { randomUUID } from 'node:crypto'
import { normalizePlan } from './index.mjs'

export { declineProposal } from './index.mjs'

const maxSteps = 12
const maxBytes = 64 * 1024
const limits = { title: 500, context: 4000, files: 2000, expected: 2000 }
const string = (description) => ({ type: 'string', description })
const object = (properties) => ({
  type: 'object',
  properties,
  required: Object.keys(properties),
  additionalProperties: false,
})
const references = (description) => ({ type: 'array', items: { type: 'string' }, description })

// The structured output is a draft only. Launch policy, identities and
// approval metadata come from Relay and the developer, never from the model.
const step = object({
  id: string('Unique step ID of 1–80 letters, digits, underscores or hyphens.'),
  worker: string('Exact ID of an active project worker.'),
  title: string('One specific assignment of at most 500 characters.'),
  context: string('Relevant context of at most 4000 characters, or an empty string.'),
  expected: string('Verifiable success criteria of at most 2000 characters.'),
  files: string('Relevant paths of at most 2000 characters, or an empty string.'),
  review: { type: 'boolean', description: 'Require developer review of this result.' },
  deps: references('Direct prerequisite step IDs in this proposal.'),
  codeDeps: references('Subset of deps requiring verified committed code in this checkout.'),
})

export const proposalSchema = object({
  goal: string('Mission goal of at most 4000 characters.'),
  steps: { type: 'array', minItems: 1, maxItems: maxSteps, items: step },
})

function fields(value, schema, label) {
  if (
    !value ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    Object.keys(value).length !== schema.required.length ||
    !schema.required.every((key) => Object.hasOwn(value, key))
  )
    throw new Error(label + ' has missing or unapproved fields.')
}

function owner(p, id) {
  const workers = p.workers.filter((w) => w.id === id)
  if (typeof id !== 'string' || !id || id !== id.trim() || workers.length !== 1 || workers[0].archived)
    throw new Error('The proposal must use exact active worker IDs from this project.')
}

export function parseProposal(p, t, attemptId, text) {
  owner(p, t?.worker)
  if (typeof attemptId !== 'string' || !attemptId.trim()) throw new Error('Missing planning attempt.')
  if (typeof text !== 'string' || Buffer.byteLength(text) > maxBytes)
    throw new Error('The proposal must be JSON within 64 KiB.')
  let data
  try {
    data = JSON.parse(text)
  } catch {
    throw new Error('The lead did not return a valid JSON proposal.')
  }
  fields(data, proposalSchema, 'Proposal')
  if (typeof data.goal !== 'string' || data.goal.length > 4000)
    throw new Error('The proposal goal must be text within 4000 characters.')
  if (!Array.isArray(data.steps) || !data.steps.length || data.steps.length > maxSteps)
    throw new Error('A proposal needs 1 to 12 steps.')
  for (const [index, item] of data.steps.entries()) {
    const label = 'Proposal step ' + (index + 1)
    fields(item, step, label)
    owner(p, item.worker)
    for (const [key, limit] of Object.entries(limits))
      if (typeof item[key] !== 'string' || item[key].length > limit)
        throw new Error(label + ' ' + key + ' must be text within ' + limit + ' characters.')
    if (!item.expected.trim()) throw new Error(label + ' must describe the expected result.')
  }
  const { goal, steps } = normalizePlan(data)
  return { id: randomUUID(), at: Date.now(), attempt: attemptId, worker: t.worker, goal, steps }
}
