import { createHash } from 'node:crypto'

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/
const identity = /^(?:(?:client|customer|sponsor|project)(?: name)?|(?:business|project) sponsor(?: name)?)$/u
const identifier =
  /^(?:(?:client|customer|project|sponsor)(?: account)?|account|(?:business|project) sponsor) ?(?:id|identifier|number|no\.?|code|#|email(?: address)?)$/u
const unknown =
  /^(?:n(?: ?[./] ?)?a\.?|none|unknown|unassigned|not (?:yet )?(?:provided|applicable|available|assigned|known|set)|to be (?:assigned|determined)|tbd|client|customer|sponsor|project|same(?: as before)?)$/u
const compare = /\b(?:(?:previous|prior|last) (?:week|period)|week over week)\b/u
const bulletNumbers = ['one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten']
const bullets =
  /^(?:(?:use|write|provide) |(?:keep|limit|shorten) (?:the )?(?:summary|report) to )?(only |exactly |at most )?(\d{1,2}|one|two|three|four|five|six|seven|eight|nine|ten) (?:bullets?|bullet points?)(?: (?:in|for) (?:the )?(?:summary|report))?$/u

function normalize(value) {
  return value.normalize('NFKC').trim().toLowerCase().replace(/\s+/gu, ' ')
}

function meaningful(value) {
  return (normalize(value).match(/[+−-]?\p{N}+(?:[.,]\p{N}+)*|[\p{L}\p{M}]+/gu) ?? []).join(' ')
}

function identifiesClient(label) {
  return normalize(label.replace(/[()/&,:+]/gu, (mark) => ('/&,+'.includes(mark) ? ' and ' : ' ')))
    .split(/ (?:and|or) /u)
    .every((part) => identity.test(part))
}

function clientGroup(inputs, positions, idPositions) {
  const names = positions.map((index) => normalize(inputs[index]))
  if (names.some((name) => name.length > 160 || /[\p{Cc}\p{Bidi_Control}]/u.test(name))) return
  if (!names.every((name) => /[\p{L}\p{N}]/u.test(name) && !unknown.test(name))) return
  const legacy = JSON.stringify(names)
  if (!idPositions.length) return { group: legacy }

  // IDs can be case sensitive. Only trim incidental outer whitespace.
  const codes = idPositions.map((index) => inputs[index].trim())
  for (const code of codes) {
    if (code.length > 160 || /[\p{Cc}\p{Bidi_Control}]/u.test(code)) return
    if (!/[\p{L}\p{N}]/u.test(code) || unknown.test(normalize(code))) return
  }
  return { group: JSON.stringify([names, codes]), legacy }
}

export function correctionPreference(correction) {
  if (typeof correction !== 'string' || correction.length > 300) return ''
  // The word-only comparison for reports would turn “< 3” and “3+” into “3”.
  // Leave qualifiers intact so unsupported limits cannot imply an exact count.
  const value = normalize(correction)
    .replace(/^please,? /u, '')
    .replace(/[.!]+$/u, '')
  // Suggest only reusable formatting supported by the explicit correction.
  // Never make client details or text pasted into a correction into a preference.
  const match = bullets.exec(value)
  if (match) {
    const count = /^\d+$/u.test(match[2]) ? Number(match[2]) : bulletNumbers.indexOf(match[2]) + 1
    if (count >= 1 && count <= bulletNumbers.length) {
      const limit = match[1] === 'at most ' ? 'up to ' : ''
      return `Use ${limit}${bulletNumbers[count - 1]} ${count === 1 ? 'bullet' : 'bullets'} in the summary.`
    }
  }
  if (/^(?:use|write in) (?:plain|simple) language$/u.test(value)) return 'Use plain language.'
  if (/^(?:keep|make) (?:it|(?:the )?(?:summary|report)) (?:short|concise)$/u.test(value))
    return 'Keep the report concise.'
  return ''
}

function reusableSteps(routine, newer, older) {
  const comparison =
    compare.test(meaningful([routine.instructions, ...routine.fields].join(' '))) ||
    (compare.test(newer.output) && compare.test(older.output))
  return [
    'Use the fresh values supplied for every routine field.',
    comparison
      ? 'Compare the current figures with the previous period when both are supplied. Flag missing figures.'
      : 'Summarize the current facts and flag information that is missing.',
    'Return one summary for review. Include progress, decisions and next steps when supplied. Keep all details in that summary with no additional sections.',
  ].join('\n')
}

export function suggestRoutine(version, entries, learning, isDismissed = () => false) {
  const revision = version?.revision
  const routine = version?.routine
  if (
    learning?.enabled !== true ||
    !Number.isSafeInteger(revision) ||
    revision < 1 ||
    !Array.isArray(routine?.fields) ||
    !routine.fields.every((field) => typeof field === 'string') ||
    !Array.isArray(entries) ||
    !Array.isArray(learning.observations)
  )
    return null

  const positions = routine.fields.flatMap((field, index) => (identifiesClient(field) ? [index] : []))
  if (!positions.length) return null

  // An explicit ID narrows a named client/project. Never treat a change
  // of client as new facts, or infer a routine from an ID alone.
  const idPositions = routine.fields.flatMap((field, index) =>
    identifier.test(normalize(field.replace(/[():_-]/gu, ' '))) ? [index] : [],
  )
  const saved = new Map(
    entries.filter((entry) => entry?.revision === revision).map((entry) => [entry.id, entry]),
  )
  const seen = new Set()
  const examples = []
  for (const observation of learning.observations) {
    if (
      observation?.revision !== revision ||
      typeof observation.id !== 'string' ||
      !uuid.test(observation.id) ||
      seen.has(observation.id)
    )
      continue
    const entry = saved.get(observation.id)
    if (
      !entry ||
      !Number.isSafeInteger(entry.createdAt) ||
      entry.createdAt !== observation.createdAt ||
      !Array.isArray(entry.inputs) ||
      entry.inputs.length !== routine.fields.length ||
      !entry.inputs.every((input) => typeof input === 'string') ||
      typeof entry.output !== 'string'
    )
      continue
    seen.add(entry.id)

    const client = clientGroup(entry.inputs, positions, idPositions)
    if (!client) continue
    const fresh = entry.inputs
      .filter((_, index) => !positions.includes(index) && !idPositions.includes(index))
      .map(meaningful)
    const output = meaningful(entry.output)
    if (!fresh.some(Boolean) || !output) continue
    examples.push({ observation, ...client, fresh: JSON.stringify(fresh), output })
  }

  examples.sort((a, b) => b.observation.createdAt - a.observation.createdAt)
  for (const [index, newer] of examples.entries()) {
    const older = examples
      .slice(index + 1)
      .find(
        (candidate) =>
          candidate.group === newer.group &&
          candidate.fresh !== newer.fresh &&
          candidate.output !== newer.output,
      )
    if (!older) continue

    const repeated = correctionPreference(newer.observation.correction)
    const preference =
      repeated && repeated === correctionPreference(older.observation.correction) ? repeated : ''
    // The caller keeps dismissal keys per routine space. Report and observation
    // IDs do not participate, so newer matching reports do not reset a dismissal.
    const key = (group) =>
      createHash('sha256')
        .update(
          JSON.stringify([
            'routine-pattern:v1',
            revision,
            routine.name,
            routine.instructions,
            routine.fields,
            version.fieldIds,
            group,
          ]),
        )
        .digest('hex')
    // Preserve project-wide dismissals made before the ID field was recognized.
    const id = key(newer.group)
    if (isDismissed(id) || (newer.legacy && isDismissed(key(newer.legacy)))) continue
    return {
      id,
      revision,
      exampleIds: [newer.observation.id, older.observation.id],
      instructions: reusableSteps(routine, newer, older),
      preference,
      reason:
        'Two reports you opted into learning from used this routine for the same client or project with different inputs and outputs.' +
        (preference ? ' Both include the same formatting correction.' : ''),
    }
  }
  return null
}
