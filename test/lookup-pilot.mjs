// Offline only. Run with node test/lookup-pilot.mjs. No query labels enter the index.
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { lookupNotes } from '../server/project-lookup.mjs'
import { decisionRevision, readableDecision } from '../server/decision-gates.mjs'
import { makeProject, Store } from '../server/store.mjs'
import { corpus } from './helpers/lookup-corpus.mjs'

const modes = ['literal', 'substring', 'words', 'porter']
const classes = ['exact', 'reordered', 'inflected', 'paraphrase', 'scoped', 'scopedKeywords', 'absent']
const decision = (id, text, extra) => ({ id, text, decision: true, revision: 1, ...extra })
function reload(notes) {
  const store = new Store(':memory:')
  try {
    const p = makeProject('Lookup pilot', '/fixture', 'main')
    p.notes = notes.map((n, i) => ({ at: notes.length - i, ...n }))
    store.save(p)
    return store.load()[0]
  } finally {
    store.close()
  }
}

// Use Relay's exact read for ambiguity, revision, timestamp and withdrawal checks.
// Never return the indexed copy. Keep fallback excerpts within the same 384-unit
// budget as literal matches and don't split surrogate pairs.
function current(p, { id, revision }) {
  try {
    const { entry } = lookupNotes(p, { id, revision })
    if (entry.kind !== 'decision') return
    if (entry.text.length <= 384) return entry
    const text = entry.text.slice(0, 384)
    return { ...entry, text: text.isWellFormed() ? text : text.slice(0, -1), truncated: true }
  } catch (error) {
    if (!/entry is unavailable or changed|Search with a literal query/.test(error.message)) throw error
  }
}

function fallbackTerms(query) {
  // Full-sentence questions can end in a question mark. Code, paths and
  // mixed identifiers retain the exact literal contract in every arm.
  const words = query.trim().replace(/\?$/, '').trim()
  if (/[^\p{L} ]/u.test(words)) return []
  const terms = words.toLowerCase().split(/ +/)
  return terms.length >= 2 ? terms : []
}

function compare(p, run) {
  const rows = []
  const db = new DatabaseSync(':memory:')
  try {
    db.exec("CREATE VIRTUAL TABLE notes USING fts5(text, tokenize='porter unicode61')")
    const insert = db.prepare('INSERT INTO notes(rowid,text) VALUES (?,?)')
    for (const n of p.notes) {
      if (!readableDecision(n)) continue
      const ref = { id: n.id, revision: decisionRevision(n) }
      if (!current(p, ref)) continue
      const text = n.text.toLowerCase()
      rows.push({ ...ref, text, words: new Set(text.match(/[\p{L}\p{N}]+/gu)) })
      insert.run(rows.length, n.text)
    }
    // Preserve newest-first for both scans and use the same order to break rank ties.
    const ranked = db.prepare('SELECT rowid FROM notes WHERE notes MATCH ? ORDER BY rank,rowid')
    function top(hits) {
      const matches = []
      for (const row of hits) {
        const entry = current(p, row)
        if (entry) matches.push(entry)
        if (matches.length === 5) break
      }
      return matches
    }
    function search(query) {
      const literal = lookupNotes(p, { query, kind: 'decision' }).matches
      const terms = fallbackTerms(query)
      if (literal.length || !terms.length) return Object.fromEntries(modes.map((m) => [m, literal]))
      // Quote each validated word, including FTS operators, and bind the expression.
      const expression = terms.map((word) => '"' + word + '"').join(' AND ')
      return {
        literal,
        substring: top(rows.filter((r) => terms.every((term) => r.text.includes(term)))),
        words: top(rows.filter((r) => terms.every((term) => r.words.has(term)))),
        porter: top(ranked.all(expression).map((r) => rows[r.rowid - 1])),
      }
    }
    return run(search)
  } finally {
    db.close()
  }
}

const secret = 'forbidden zeppelin'
const decoys = [
  decision('withdrawn', secret, { withdrawn: true }),
  decision('bad', secret, { revision: 0 }),
  decision('bad-time', secret, { at: null }),
  decision('duplicate', secret),
  decision('duplicate', secret),
  decision('finding', secret, { decision: false }),
]
const privateFields = { history: [{ text: secret }], source: secret, suggestedGuidance: secret }

function controls() {
  // All keywords can occur in the same entry without resolving the request.
  const scopes = reload([decision('builds', 'Sign Windows releases. Archive Linux builds.')])
  compare(scopes, (search) => {
    const hits = search('sign Linux releases')
    assert.deepEqual(hits.literal, [])
    for (const mode of modes.slice(1)) assert.equal(hits[mode][0]?.id, 'builds')
  })

  const live = Array.from({ length: 8 }, (_, i) =>
    decision('r' + i, 'Quartz carbon src auth token ts', privateFields),
  )
  const p = reload([...decoys, ...live])
  compare(p, (search) => {
    for (const q of [
      secret,
      'zeppelin forbidden',
      'auth.token',
      'src/auth/token.ts',
      'auth',
      'auth OR token',
    ]) {
      const expected = lookupNotes(p, { query: q, kind: 'decision' }).matches
      if (q !== 'auth') assert.deepEqual(expected, [])
      for (const hits of Object.values(search(q))) assert.deepEqual(hits, expected)
    }
    assert.deepEqual(fallbackTerms('Policy scope?'), ['policy', 'scope'])
    assert.deepEqual(fallbackTerms('auth.token'), [])
    assert.deepEqual(fallbackTerms('src/auth/token.ts'), [])
    assert.deepEqual(fallbackTerms('payment'), [])
    const check = (ids) => {
      const hits = search('CARBON quartz')
      assert.deepEqual(hits.literal, [])
      for (const mode of modes.slice(1)) {
        assert.deepEqual(
          hits[mode].map((m) => m.id),
          ids,
        )
        assert.ok(!JSON.stringify(hits[mode]).includes(secret))
      }
    }
    check(['r0', 'r1', 'r2', 'r3', 'r4'])
    const [revised, withdrawn, finding, duplicate] = p.notes.slice(-8)
    revised.revision++
    withdrawn.withdrawn = true
    finding.decision = false
    p.notes.push({ ...duplicate })
    check(['r4', 'r5', 'r6', 'r7'])
  })
}

controls()
assert.equal(corpus.length, new Set(corpus.map((c) => c.id)).size)
assert.ok(corpus.length > 10)
for (const c of corpus) {
  assert.ok(c.text.toLowerCase().includes(c.exact.toLowerCase()))
  for (const name of classes) assert.ok(c[name]?.trim(), c.id + ' missing ' + name)
}
const targets = corpus.map(({ id, text }) => decision(id, text, privateFields))
const others = corpus.flatMap(({ distractor, conflict }, i) => [
  decision('other-' + i, distractor),
  decision('scope-' + i, conflict),
])
const project = reload([...decoys, ...others, ...targets])
for (const n of [...others, ...targets]) assert.ok(current(project, n))

// A wrong first hit is counted only for answerable queries. Ambiguity means
// multiple returned candidates. Bytes sum individual JSON records (zero for no hits).
compare(project, (search) => {
  const stats = []
  for (const kind of classes) {
    const rows = modes.map((mode) => ({
      mode,
      kind,
      queries: corpus.length,
      fallbackQueries: 0,
      rightFirst: 0,
      wrongFirst: 0,
      inTop5: 0,
      ambiguous: 0,
      absentWithResults: 0,
      candidateBytes: 0,
    }))
    for (const item of corpus) {
      const matches = search(item[kind])
      for (const row of rows) {
        const hits = matches[row.mode]
        if (matches.literal.length || !fallbackTerms(item[kind]).length)
          assert.deepEqual(hits, matches.literal)
        else if (row.mode !== 'literal') row.fallbackQueries++
        assert.ok(hits.length <= 5)
        if (hits.length > 1) row.ambiguous++
        for (const hit of hits) row.candidateBytes += Buffer.byteLength(JSON.stringify(hit))
        if (kind === 'absent') {
          if (hits.length) row.absentWithResults++
        } else {
          if (hits[0]?.id === item.id) row.rightFirst++
          else if (hits.length) row.wrongFirst++
          if (hits.some((hit) => hit.id === item.id)) row.inTop5++
        }
      }
    }
    stats.push(...rows)
  }
  console.log(JSON.stringify(stats))
})
