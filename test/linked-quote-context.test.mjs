import assert from 'node:assert/strict'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'

const { outputFiles } = await build({
  entryPoints: [fileURLToPath(new URL('../src/linked/quoteContext.ts', import.meta.url))],
  bundle: true,
  format: 'esm',
  write: false,
})
const { quoteContext, quoteMatches } = await import(
  'data:text/javascript,' + encodeURIComponent(outputFiles[0].text)
)
const plan = {
  title: 'Juniper launch',
  body: 'Launch is not approved. Proposed for May 10.',
  date: '2027-05-10',
  owner: 'Maya Chen',
  status: 'Pending',
}

test('a quoted fragment keeps the original negation, date, name and status', () => {
  for (const [field, fragment] of Object.entries({
    title: 'Junip',
    body: 'approved',
    date: '05-1',
    owner: 'Chen',
    status: 'Pend',
  })) {
    assert.equal(quoteContext(plan, fragment), plan[field])
  }
  const body = 'Approval is\r\nNOT\tgranted. Do not announce.'
  assert.equal(quoteContext({ ...plan, body }, 'granted'), body)
})

test('all matching fields remain distinct and nearby repeats keep both meanings', () => {
  const body = 'Artwork approved. Launch not approved.'
  const item = { ...plan, body, status: 'Preapproved artwork', title: 'Unapproved launch' }
  assert.equal(
    quoteContext(item, 'approved'),
    'Title · Unapproved launch\nNotes · Artwork approved. Launch not approved.\nStatus · Preapproved artwork',
  )
})

test('long notes keep separate early and late uses with visible omissions', () => {
  const filler = 'Release notes. '.repeat(340)
  const body = filler + 'Artwork approved. ' + filler + 'Launch not approved. ' + filler
  const context = quoteContext({ ...plan, body }, 'approved')
  assert.match(
    context,
    /^…(?:Release|notes\.) .*Artwork approved\. .* … .*Launch not approved\. .* (?:Release|notes\.)…$/,
  )
  assert.ok(context.length < 520)
  assert.equal(context.split('approved').length, 3)
  const adjacent = quoteContext(
    { ...plan, body: filler + 'Approved? Approved only for testing.' },
    'Approved',
  )
  assert.ok(adjacent.endsWith('Approved? Approved only for testing.'))
})

test('Unicode cuts preserve grapheme clusters on both edges and the complete quoted text', () => {
  const quote = 'まだ確認していません。'.repeat(21) + 'Launch 🐝'
  assert.equal(quote.length, 240)
  for (const symbol of ['👩🏾‍🔧', '🇯🇵', 'e\u0301', '🌷']) {
    const side = symbol.repeat(500)
    const context = quoteContext({ ...plan, body: side + quote + side }, quote)
    assert.ok(context.isWellFormed())
    assert.equal(context.replaceAll(symbol, ''), '…' + quote + '…')
    assert.ok(context.length < 520)
  }
})

test('only exact matches in the five saved fields can supply context', () => {
  const item = { ...plan, id: 'secret', source: { text: 'secret approved' } }
  for (const quote of ['', ' ', 'secret', 'APPROVED', 'launchLaunch']) {
    assert.equal(quoteContext(item, quote), '')
    assert.deepEqual(quoteMatches(item, quote), [])
  }
  assert.equal(quoteContext(item, 'approved'), plan.body)
})

test('all exact matches use field-local selection offsets including overlaps and emoji', () => {
  const item = { ...plan, title: 'aaaa', body: '🎨 aa', status: 'aa' }
  assert.deepEqual(quoteMatches(item, 'aa'), [
    { field: 'title', start: 0 },
    { field: 'title', start: 1 },
    { field: 'title', start: 2 },
    { field: 'body', start: 3 },
    { field: 'status', start: 0 },
  ])
})
