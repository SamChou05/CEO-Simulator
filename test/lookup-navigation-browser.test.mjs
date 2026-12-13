import test from 'node:test'
import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { detailsPage } from './helpers/details-page.mjs'

test('lookup activity opens the exact receipt from the private feed, history and thread', async (t) => {
  const harness = await detailsPage(t)
  if (!harness) return
  const { page, errors } = harness
  const worker = 'private-worker'
  const ref = 'private-collision'
  const project = 'private-project'
  const at = Date.now()
  const row = { id: ref, at: 1, revision: 2, kind: 'decision', truncated: false }
  const event = (id, entries) => ({
    id,
    kind: 'lookup',
    worker,
    at,
    text: 'private-lookup',
    lookup: { project, entries },
  })
  const events = [
    { ...event('one', [row]), ref },
    event('multi', [row, { ...row, id: 'private-finding', kind: 'finding', truncated: true }]),
    event('miss', []),
    { id: 'legacy', kind: 'lookup', worker, at, ref, text: 'private-legacy' },
    { ...event('foreign', []), ref, lookup: { project: 'other', entries: [row] } },
  ]
  const p = {
    id: project,
    name: 'private-name',
    branch: 'main',
    cwd: '/fixture',
    workers: [{ id: worker, name: 'private-agent', role: 'Engineer', skin: 1, chat: [] }],
    issues: [],
    tasks: [{ id: ref, worker, title: 'Other task', status: 'completed', at, deps: [] }],
    messages: [{ id: ref, to: worker, text: 'Unrelated message', kind: 'message', state: 'acted', at }],
    notes: [{ id: ref, at: 1, revision: 3, decision: true, text: 'private-current-body' }],
    brief: { goals: '', constraints: '', conventions: '' },
    events,
  }
  // The expanded activity list can contain older events outside the current snapshot.
  const older = { ...events[0], at: at - 100, id: 'older' }
  const { outputFiles } = await build({
    stdin: {
      resolveDir: fileURLToPath(new URL('..', import.meta.url)),
      loader: 'tsx',
      contents: `
        import {createRoot} from 'react-dom/client'
        import {Feed} from './src/Work'
        import {EventRow} from './src/EventRow'
        window.feed=([p,older])=>{
          const go=(panel,project)=>window.events.push([project.id,panel])
          const other={...p,id:'other'}
          const sameId={...p.events[0],lookup:{...p.events[0].lookup,project:other.id}}
          const el=document.createElement('div')
          document.body.append(el)
          createRoot(el).render(<>
            <Feed p={p} go={go} privacy={{hidden:true,saved:true}} nav={()=>{}}/>
            <section id="history">
              <EventRow full p={p} e={older} go={go}/>
              <EventRow full p={other} e={sameId} go={go}/>
            </section>
          </>)
        }`,
    },
    bundle: true,
    jsx: 'automatic',
    write: false,
    outdir: 'memory',
  })
  await page.addScriptTag({ content: outputFiles.find((f) => f.path.endsWith('.js')).text })
  await page.evaluate((data) => window.feed(data), [p, older])
  const feed = page.locator('.feed')
  assert.doesNotMatch(await feed.evaluate((el) => el.outerHTML), /private-/)
  const target = (e, owner = project) => ({
    kind: 'brief',
    lookupEvent: { project: owner, id: e.id, at: e.at, worker },
  })
  const expected = [
    ...events.slice(0, 3).map((e) => target(e)),
    { kind: 'brief', id: ref },
    target(events[4], 'other'),
  ]
  const rows = feed.locator('.event-row')
  for (let i = 0; i < events.length; i++) await rows.nth(i).press('Enter')
  for (const button of await page.locator('#history .event-row').all()) await button.press('Enter')
  assert.deepEqual(await page.evaluate(() => window.events), [
    ...expected.map((panel) => [project, panel]),
    [project, target(older)],
    ['other', target(events[0], 'other')],
  ])

  await page.evaluate(
    (data) => {
      window.events = []
      window.show(data)
    },
    [p, { kind: 'thread', id: worker, tab: 'activity' }],
  )
  const links = page.locator('.modal [data-find-row] button.rd-link')
  for (let i = 0; i < events.length; i++) await links.nth(i).press('Enter')
  assert.deepEqual(await page.evaluate(() => window.events), expected)
  assert.doesNotMatch(await page.locator('.modal').innerText(), /private-current-body/)
  assert.deepEqual(errors, [])
})
