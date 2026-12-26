// A local record of paired work. The independent evaluator supplies verdicts.
// Recorded check commands are labels only. This script never executes them.
import { readFileSync, writeFileSync } from 'node:fs'
import { createInterface } from 'node:readline/promises'
import { pathToFileURL } from 'node:url'

const tools = ['codex', 'relay']
const nonnegative = (n) => Number.isFinite(n) && n >= 0
const count = (n) => Number.isSafeInteger(n) && n >= 0
const commit = (sha) =>
  typeof sha === 'string' && /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(sha) && !/^0+$/.test(sha)
const nonempty = (s) => typeof s === 'string' && s.trim()
function check(ok, message) {
  if (!ok) throw new Error(message)
}

export function template() {
  const run = () => ({
    mode: '',
    activeSeconds: null,
    elapsedSeconds: null,
    blockerSeconds: null,
    forwards: null,
    interruptions: null,
    starts: null,
    helperTurns: null,
    retries: null,
    tokens: null,
    costUSD: null,
    finalCommit: '',
    verdict: '',
    testedCommit: '',
    escapedDefects: null,
    releaseBlockers: [],
  })
  return {
    source: 'unclassified',
    independentReview: false,
    pairs: Array.from({ length: 10 }, (_, index) => ({
      task: 'case-' + (index + 1),
      category: '',
      first: tools[index % 2],
      sameOperator: null,
      startCommit: '',
      goalId: '',
      model: '',
      effort: '',
      permissions: '',
      timeLimitSeconds: null,
      acceptanceCheck: '',
      codex: run(),
      relay: run(),
    })),
  }
}

function validate(row, pair, tool) {
  const prefix = pair.task + ' / ' + tool + ' · '
  check(row && nonempty(row.mode), prefix + 'record the workflow used')
  check(
    nonnegative(row.activeSeconds) &&
      nonnegative(row.elapsedSeconds) &&
      row.elapsedSeconds > 0 &&
      row.elapsedSeconds >= row.activeSeconds,
    prefix + 'invalid active or elapsed seconds',
  )
  check(
    row.blockerSeconds === null ||
      (nonnegative(row.blockerSeconds) && row.blockerSeconds <= row.elapsedSeconds),
    prefix + 'invalid blocker time',
  )
  for (const k of ['forwards', 'interruptions', 'starts', 'helperTurns', 'retries', 'escapedDefects'])
    check(count(row[k]), prefix + 'missing or invalid ' + k)
  check(
    row.helperTurns <= row.starts &&
      row.retries <= row.starts &&
      (row.tokens === null || count(row.tokens)) &&
      (row.costUSD === null || nonnegative(row.costUSD)),
    prefix + 'invalid turns, tokens or cost',
  )
  check(
    ['pass', 'fail', 'timeout', 'abandoned'].includes(row.verdict),
    prefix + 'record independent pass, fail, timeout or abandoned',
  )
  if (['pass', 'fail'].includes(row.verdict))
    check(
      commit(row.finalCommit) && row.finalCommit === row.testedCommit,
      prefix + 'the tested revision must equal the final commit',
    )
  if (row.verdict === 'pass')
    check(row.elapsedSeconds <= pair.timeLimitSeconds, prefix + 'a timeout counts as a failure')
  check(
    Array.isArray(row.releaseBlockers) && row.releaseBlockers.every(nonempty),
    prefix + 'list any release blockers',
  )
}

function summarize(rows) {
  const successes = rows.filter((r) => r.verdict === 'pass').length
  const sum = (k) => (rows.some((r) => r[k] === null) ? null : rows.reduce((total, r) => total + r[k], 0))
  const totals = Object.fromEntries(
    [
      'activeSeconds',
      'elapsedSeconds',
      'starts',
      'helperTurns',
      'retries',
      'forwards',
      'interruptions',
      'escapedDefects',
      'tokens',
      'costUSD',
    ].map((k) => [k, sum(k)]),
  )
  const rate = (k) => (successes && totals[k] !== null ? totals[k] / successes : null)
  return {
    successes,
    ...totals,
    activeSecondsPerPass: rate('activeSeconds'),
    elapsedSecondsPerPass: rate('elapsedSeconds'),
    tokensPerPass: rate('tokens'),
    costPerPassUSD: rate('costUSD'),
  }
}
export function compare(data) {
  check(['live', 'scripted'].includes(data?.source), 'Label the data source live or scripted.')
  check(typeof data.independentReview === 'boolean', 'Record independent review status.')
  check(
    Array.isArray(data.pairs) && data.pairs.length === 10,
    'Supply all ten matched pairs, including failed attempts.',
  )
  const seen = new Set(),
    blockers = []
  for (const [index, pair] of data.pairs.entries()) {
    check(nonempty(pair?.task) && !seen.has(pair.task.trim()), 'Each task needs a unique ID.')
    seen.add(pair.task.trim())
    check(
      commit(pair.startCommit) &&
        ['category', 'goalId', 'model', 'effort', 'permissions', 'acceptanceCheck'].every((k) =>
          nonempty(pair[k]),
        ) &&
        count(pair.timeLimitSeconds) &&
        pair.timeLimitSeconds > 0 &&
        typeof pair.sameOperator === 'boolean',
      pair.task + ' · missing shared conditions',
    )
    check(
      tools.includes(pair.first) && (!index || data.pairs[index - 1].first !== pair.first),
      pair.task + ' · alternate which tool runs first',
    )
    for (const tool of tools) {
      validate(pair[tool], pair, tool)
      for (const reason of pair[tool].releaseBlockers) blockers.push({ task: pair.task, tool, reason })
    }
  }
  const [codex, relay] = tools.map((tool) => summarize(data.pairs.map((p) => p[tool])))
  const savings =
    codex.activeSecondsPerPass > 0 && relay.successes
      ? 1 - relay.activeSecondsPerPass / codex.activeSecondsPerPass
      : null
  const eligible = data.source === 'live' && data.independentReview && savings !== null
  const targetMet = eligible
    ? !blockers.length &&
      relay.successes >= codex.successes &&
      relay.escapedDefects <= codex.escapedDefects &&
      relay.activeSeconds * codex.successes * 10 <= codex.activeSeconds * relay.successes * 7
    : null
  const pairs = data.pairs.map((p) => ({
    task: p.task,
    category: p.category,
    first: p.first,
    sameOperator: p.sameOperator,
    mode: p.relay.mode,
    codex: p.codex.verdict,
    relay: p.relay.verdict,
    secondsSaved: p.codex.activeSeconds - p.relay.activeSeconds,
    blockerSeconds: [p.codex.blockerSeconds, p.relay.blockerSeconds],
  }))
  return {
    source: data.source,
    independentReview: data.independentReview,
    codex,
    relay,
    activeReductionPercent: savings === null ? null : Math.round(savings * 10000) / 100,
    targetMet,
    blockers,
    pairs,
  }
}

export async function timer(commands, now = () => performance.now()) {
  const start = now()
  let active = true,
    last = start,
    activeMs = 0
  for await (const command of commands) {
    const next = now()
    if (active) activeMs += next - last
    last = next
    if (command === 'done') return { activeSeconds: activeMs / 1000, elapsedSeconds: (next - start) / 1000 }
    if (command === 'wait') active = false
    else if (command === 'work') active = true
    else console.error('Enter work, wait or done.')
  }
  throw new Error('Timer stopped without a result.')
}

async function main([action, path]) {
  if (action === '--init' && path) {
    writeFileSync(path, JSON.stringify(template(), null, 2) + '\n', { flag: 'wx', mode: 0o600 })
    console.log('Created a blank comparison. Label the source and record both runs of every task.')
  } else if (action === '--time') {
    const input = createInterface({ input: process.stdin, output: process.stdout })
    console.error('Counting developer time. Enter wait to pause, work to resume or done to finish.')
    try {
      console.log(JSON.stringify(await timer(input)))
    } finally {
      input.close()
    }
  } else if (action === '--report' && path) {
    let data
    try {
      data = JSON.parse(readFileSync(path, 'utf8'))
    } catch {
      throw new Error('Cannot read the comparison JSON file.')
    }
    console.log(JSON.stringify(compare(data), null, 2))
  } else throw new Error('Use --init FILE, --time or --report FILE.')
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  main(process.argv.slice(2)).catch((e) => {
    console.error(e.message)
    process.exitCode = 1
  })
