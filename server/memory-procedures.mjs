import { privateText } from './files/private.mjs'

// Call workflowEvent only after a completed, opted-in operation. The source
// identifies that occurrence across retries. No titles, arguments or output
// are interpolated into either a completion or a proposed procedure.
const actions = {
  collect: ['Collect the relevant material', 'Current source material'],
  import: ['Import the records', 'Records to import'],
  filter: ['Filter the records', 'Selection criteria'],
  group: ['Group related records', 'Grouping criteria'],
  compare: ['Compare the results', 'Reference results'],
  link: ['Link related items', 'Items to link'],
  plan: ['Plan the next steps', 'Current goals and constraints'],
  assign: ['Assign owners', 'Available owners'],
  prioritize: ['Prioritize the work', 'Priorities'],
  summarize: ['Summarize the findings', 'Current findings'],
  draft: ['Draft the update', 'Current notes'],
  revise: ['Revise the draft', 'Requested changes'],
  inspect: ['Inspect the current state', 'Current state'],
  implement: ['Implement the change', 'Change requirements'],
  test: ['Run the relevant tests', 'Test scope'],
  verify: ['Check the result against the requirements', 'Acceptance criteria'],
  review: ['Review the result', 'Review criteria'],
  save: ['Save a local copy', 'Local destination'],
}

const corrections = {
  'blockers-first': ['Put blockers before progress', 'Current blockers and progress'],
  owners: ['Include an owner for each follow-up and ask about missing owners', 'Follow-ups and known owners'],
  deadlines: ['Include a due date for each follow-up', 'Current due dates'],
  sources: ['Cite the supporting sources', 'Supporting sources'],
  'remove-duplicates': ['Remove duplicate records', 'Matching criteria'],
  'edge-cases': ['Check edge cases', 'Boundary conditions'],
}

export const workflowActions = Object.freeze(Object.keys(actions))
export const workflowCorrections = Object.freeze(Object.keys(corrections))

const prefix = 'Completed workflow · '
const separator = ' → '
const correctionMarker = ' · Corrections · '
const custom = /^custom-[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/
const positive = (n) => Number.isSafeInteger(n) && n > 0
const credential =
  /\b(?:(?:password|passphrase|secret|token|api[_-]?key|authorization|cookie):|(?:sk-|ghp_|github_pat_|xox[baprs]-)[\w-]{6,})/i

function validSource(source) {
  return (
    source &&
    Object.getPrototypeOf(source) === Object.prototype &&
    Reflect.ownKeys(source).length === 4 &&
    ['space', 'kind', 'id', 'revision'].every((key) => {
      const field = Object.getOwnPropertyDescriptor(source, key)
      return field?.enumerable && Object.hasOwn(field, 'value')
    }) &&
    typeof source.space === 'string' &&
    (['today', 'coding', 'content', 'operations'].includes(source.space) || custom.test(source.space)) &&
    typeof source.kind === 'string' &&
    /^[\w.-]{1,64}$/.test(source.kind) &&
    typeof source.id === 'string' &&
    /^[\w.:/-]{1,160}$/.test(source.id) &&
    [source.kind, source.id].every((value) => !privateText(value) && !credential.test(value)) &&
    positive(source.revision)
  )
}

function labels(keys, vocabulary) {
  return keys.map((key) => vocabulary[key][0]).join(separator)
}

function encode(sequence, fixes) {
  const suffix = fixes.length ? correctionMarker + labels(fixes, corrections) : ''
  return prefix + labels(sequence, actions) + suffix
}

// `correction` is a known correction key or array of keys, never free text.
export function workflowEvent(source, sequence, correction = []) {
  const fixes = Array.isArray(correction) ? correction : [correction]
  if (
    !validSource(source) ||
    !Array.isArray(sequence) ||
    !sequence.length ||
    sequence.length > 12 ||
    ![...sequence].every((key) => workflowActions.includes(key)) ||
    fixes.length > workflowCorrections.length ||
    ![...fixes].every((key) => workflowCorrections.includes(key)) ||
    new Set(fixes).size !== fixes.length
  )
    throw new TypeError('Invalid completed workflow.')
  return {
    kind: 'event',
    text: encode(
      sequence,
      workflowCorrections.filter((key) => fixes.includes(key)),
    ),
    sources: [{ ...source }],
  }
}

function decode(text) {
  if (typeof text !== 'string' || text.length > 1000 || !text.startsWith(prefix)) return
  const [steps, changes] = text.slice(prefix.length).split(correctionMarker)
  const sequence = steps.split(separator).map((label) => workflowActions.find((k) => actions[k][0] === label))
  const changed = changes?.split(separator) ?? []
  const fixes = workflowCorrections.filter((key) => changed.includes(corrections[key][0]))
  if (sequence.length <= 12 && sequence.every(Boolean) && encode(sequence, fixes) === text)
    return { sequence, fixes }
}

// Resolve supersession before checking the text. Ambiguous equal revisions
// are unusable as evidence, and retries of the same source count only once.
function sameEvidence(a, b) {
  if (a === b) return true
  return (
    a &&
    a.text === b.text &&
    a.space === b.space &&
    a.kind === b.kind &&
    a.scope === b.scope &&
    Array.isArray(a.sources) &&
    Array.isArray(b.sources) &&
    a.sources.length === 1 &&
    b.sources.length === 1 &&
    validSource(a.sources[0]) &&
    validSource(b.sources[0]) &&
    Object.keys(a.sources[0]).every((key) => a.sources[0][key] === b.sources[0][key])
  )
}

function byTime(a, b) {
  return b.updatedAt - a.updatedAt || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
}

function newest(rows, key, revision) {
  const latest = new Map()
  for (const row of rows) {
    const id = key(row)
    const rev = revision(row)
    const prior = latest.get(id)
    if (!prior || rev > prior.rev) latest.set(id, { rev, row })
    else if (rev === prior.rev && !sameEvidence(prior.row, row)) prior.row = null
    else if (rev === prior.rev && byTime(row, prior.row) < 0) prior.row = row
  }
  return [...latest.values()].flatMap(({ row }) => (row ? [row] : []))
}

function examples(items) {
  const rows = items.filter(
    (item) => typeof item?.id === 'string' && item.id && positive(item.revision) && positive(item.updatedAt),
  )
  const latest = newest(
    rows,
    (item) => item.id,
    (item) => item.revision,
  )
  const events = latest.filter(
    (item) =>
      item.kind === 'event' &&
      item.scope === 'workspace' &&
      Array.isArray(item.sources) &&
      item.sources.length === 1 &&
      validSource(item.sources[0]) &&
      item.space === item.sources[0].space,
  )
  if (new Set(events.map((item) => item.space)).size > 1) return []
  const unique = newest(
    events,
    ({ sources: [source] }) => source.kind + '/' + source.id,
    (item) => item.sources[0].revision,
  )
  return unique.sort(byTime).flatMap((item) => {
    const event = decode(item.text)
    return event ? [{ ...event, source: item.sources[0] }] : []
  })
}

function proposal(sequence, evidence) {
  // A correction describes the completed workflow. Never transfer it to
  // an interior fragment where the corrected action may be missing.
  const fixes = workflowCorrections.filter(
    (key) =>
      evidence.filter((e) => e.sequence.length === sequence.length && e.fixes.includes(key)).length >= 2,
  )
  const parts = sequence.map((key) => actions[key])
  let index = sequence.length
  while (index && ['verify', 'review', 'save'].includes(sequence[index - 1])) index--
  parts.splice(index, 0, ...fixes.map((key) => corrections[key]))
  const steps = parts.map(([label]) => label)
  const reason = `The same sequence appeared in ${evidence.length} completed workflows.`
  return {
    text: steps.join('. ') + '.',
    sources: evidence.map(({ source }) => ({ ...source })),
    steps,
    inputs: [...new Set(parts.map(([, input]) => input))],
    reason: reason + (fixes.length ? ' Each suggested correction appeared in at least two examples.' : ''),
  }
}

// Pass the authorized snapshot for one contributing workspace. Only exact
// completion records count. No natural language, approvals or new work are
// inferred from other memories.
export function proposeProcedures(items) {
  if (!Array.isArray(items)) return []
  const groups = new Map()
  for (const event of examples(items)) {
    const { sequence, source } = event
    const seen = new Set()
    // Keep steps contiguous, without inventing a shortcut across skipped
    // checks. Two steps are sufficient only for a whole workflow.
    for (let start = 0; start < sequence.length; start++) {
      for (let end = start + (sequence.length === 2 ? 2 : 3); end <= sequence.length; end++) {
        const run = sequence.slice(start, end)
        if (new Set(run).size < 2 || run.every((k) => ['verify', 'review', 'save'].includes(k))) continue
        const key = source.kind + '/' + run.join('/')
        if (seen.has(key)) continue
        seen.add(key)
        if (!groups.has(key)) groups.set(key, { run, evidence: [] })
        groups.get(key).evidence.push(event)
      }
    }
  }
  // Prefer maximal sequences. Drop a shorter run when the same examples
  // also support an adjacent step on either side.
  const subsumed = new Set()
  for (const [key, { run, evidence }] of groups) {
    if (evidence.length < 2 || run.length <= 3) continue
    const prefix = key.slice(0, key.indexOf('/') + 1)
    for (const part of [run.slice(1), run.slice(0, -1)]) {
      const partKey = prefix + part.join('/')
      if (groups.get(partKey)?.evidence.length === evidence.length) subsumed.add(partKey)
    }
  }
  return [...groups]
    .filter(([key, group]) => group.evidence.length >= 2 && !subsumed.has(key))
    .sort(
      ([a, x], [b, y]) =>
        y.evidence.length - x.evidence.length || y.run.length - x.run.length || (a < b ? -1 : 1),
    )
    .map(([, { run, evidence }]) => proposal(run, evidence.slice(0, 8)))
}
