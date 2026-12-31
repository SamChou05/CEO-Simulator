// The caller supplies one workspace's current, opted-in examples. Excerpts are
// evidence of similarity only. Nothing here infers success, consent or a skill.
const segmenter = new Intl.Segmenter('en', { granularity: 'word' })
const filler = new Set(
  (
    'a an the my our your i we you this that these those it me for of in on by with at from to into and then ' +
    'is are was were can could would should please will do have help need again same now just next new latest ' +
    'today yesterday last week weekly month monthly day daily year file data task work done completed result ' +
    'here using use make run check review draft prepare write give show short concise bullet bullets list table ' +
    'one two three four five six seven eight nine ten'
  ).split(' '),
)
// A change of direction can be one word in an otherwise identical request.
// Use these words only as vetoes, never to define a workflow.
const direction =
  /^(?:not|no|never|without|except|avoid|omit|only|include|exclude|add|remove|create|delete|keep|retain|restore|undo|enable|disable|open|close|start|stop|allow|deny|grant|revoke|approve|reject|increase|decrease|raise|lower|accept|decline|send|publish|cancel|archive|unarchive|install|uninstall|off|replace|hide|private|public|internal|external|.*n['’]t)$/u

function words(value) {
  if (typeof value !== 'string') return []
  const terms = []
  for (const { segment, isWordLike } of segmenter.segment(value.normalize('NFKC').toLowerCase())) {
    if (isWordLike) terms.push(segment.replace(/['’]s$/u, ''))
  }
  return terms
}

function independent(a, b) {
  return (
    a.project === b.project &&
    a.id !== b.id &&
    (!a.task || a.task !== b.task) &&
    (a.input !== b.input || (a.sourceSet && a.sourceSet === b.sourceSet && a.versions !== b.versions)) &&
    a.output !== b.output
  )
}

function example(row) {
  if (!row?.id || !['applied', 'completed'].includes(row.outcome)) return
  const request = words(row.request)
  const result = words(row.result)
  if (!request.length || !result.length) return
  return { ...row, request, result, input: request.join(' '), output: result.join(' ') }
}

// Manual selection may connect differently worded requests, but cannot turn
// a retry, a copied answer or two projects into independent evidence.
export function independentExamples(examples) {
  if (!Array.isArray(examples) || examples.length < 2 || examples.length > 6) return false
  const rows = Array.from(examples, example)
  return rows.every((row, i) => row && rows.slice(0, i).every((prior) => independent(prior, row)))
}

function terms(tokens) {
  return tokens.filter((word) => !filler.has(word) && /\p{L}/u.test(word))
}

function pairs(sequence) {
  return new Set(sequence.slice(1).map((term, i) => sequence[i] + ' ' + term))
}

function signals(row) {
  const request = terms(row.request).filter((term) => term !== 'report' && term !== 'update')
  // Preserve which words were attached to a direction. Identical bags of
  // words can mean the reverse (e.g. moving from cold to live vs live to cold).
  const about = request.indexOf('about')
  const roles = new Map()
  let role
  for (const word of row.request) {
    if (direction.test(word) || word === 'from' || word === 'to') role = word
    else if (role && !filler.has(word)) {
      roles.set(word, role)
      role = undefined
    }
  }
  // A tool's start and finish describe one action. Sending the request
  // and receiving the answer alone reveal no intermediate work.
  const actions = row.steps.filter((s) => !/^(?:request\.sent|result\.received|tool\.started)/u.test(s))
  return {
    ...row,
    roles,
    topic: about >= 0 ? new Set(request.slice(about + 1)) : undefined,
    head: request[0],
    second: request[1],
    intent: row.request.filter((term) => direction.test(term)).join(' '),
    request: new Set(request),
    phrases: pairs(request),
    result: new Set(terms(row.result)),
    transitions: pairs(actions),
    feedback: row.correction?.normalize('NFKC').trim(),
  }
}

function related(a, b) {
  if (!independent(a, b) || a.intent !== b.intent) return false
  const common = a.request.intersection(b.request).size
  // Overlap of half the words on average, or 40% with a shared phrase,
  // corroborating steps or feedback, and overlap in both excerpts.
  const size = a.request.size + b.request.size
  if (common < 2 || 5 * common < size) return false
  if (a.topic && b.topic && a.topic.isDisjointFrom(b.topic)) return false
  for (const [term, role] of a.roles) {
    if (b.roles.has(term) && role !== b.roles.get(term)) return false
  }
  // One request introduces a different leading action on the same subject.
  if (a.head !== b.head && (a.head === b.second || b.head === a.second)) return false
  const results = a.result.intersection(b.result).size
  if (!results) return false
  const phrase = !a.phrases.isDisjointFrom(b.phrases)
  const trace = !a.transitions.isDisjointFrom(b.transitions)
  const correction = a.feedback && a.feedback === b.feedback
  if (4 * common < size) return phrase && common >= 3 && results >= 2 && !!(trace || correction)
  if (common === 2) return phrase && results >= 2
  if (!phrase && common < 4) return results >= 2 && !!(trace || correction)
  return results >= 2 || trace || !!correction
}

function describe(group) {
  const steps = group.map((row) => row.transitions).reduce((a, b) => a.intersection(b))
  const corrections = group.map((row) => row.feedback).filter(Boolean)
  let reason = `${group.length} requests share wording and have similar result excerpts.`
  if (new Set(group.map((row) => row.input)).size < group.length)
    reason += ' A repeated request used a new source revision.'
  if (steps.size) reason += ' Two steps recur in the same order.'
  if (new Set(corrections).size < corrections.length) reason += ' You repeated a correction.'
  return { ids: group.map((row) => row.id), reason }
}

export function discoverWorkflows(examples) {
  if (!Array.isArray(examples)) return []
  const rows = examples.map(example).filter(Boolean)
  rows.sort((a, b) => b.at - a.at || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
  const groups = []
  const seen = new Set()
  for (const row of rows) {
    const keys = [
      ['id', row.id],
      ['request', row.project, row.input, row.sourceSet, row.versions],
      ['result', row.project, row.output],
    ]
    if (row.task) keys.push(['task', row.project, row.task])
    const identities = keys.map((key) => JSON.stringify(key))
    const repeated = identities.some((key) => seen.has(key))
    for (const key of identities) seen.add(key)
    if (repeated) continue
    const candidate = signals(row)
    // Compare every member. A request covering two topics must not bridge
    // two unrelated groups. Keep just the newest examples of each pattern.
    const group = groups.find((members) => members.every((member) => related(member, candidate)))
    if (!group) groups.push([candidate])
    else if (group.length < 6) group.push(candidate)
  }
  return groups
    .filter((group) => group.length >= 2)
    .slice(0, 6)
    .map(describe)
}
