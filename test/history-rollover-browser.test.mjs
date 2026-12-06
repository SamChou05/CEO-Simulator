import { workspaceLink } from './helpers/workspace-nav.mjs'
import assert from 'node:assert/strict'
import test from 'node:test'
import { chromium } from 'playwright'
import { Store, makeProject } from '../server/store.mjs'
import { Coordinator } from '../server/coordinator.mjs'
import { EventEmitter } from 'node:events'
import { workspaceBundle } from './helpers/workspace-bundle.mjs'

test(
  'an open lookup survives Activity rollover with one project-local delta',
  { timeout: 24000 },
  async (t) => {
    let browser
    try {
      browser = await chromium.launch()
    } catch (error) {
      if (!error.message.includes("Executable doesn't exist")) throw error
      return t.skip('Install Playwright Chromium')
    }
    t.after(() => browser.close())
    const page = await browser.newPage({ offline: true, viewport: { width: 1400, height: 900 } })
    page.setDefaultTimeout(5000)
    const db = new Store(':memory:')
    t.after(() => db.close())
    const projects = ['Sky', 'Cloud'].map((name) => makeProject(name, '/fixture/' + name, 'main'))
    const marker = (text, id, at = Date.now()) => ({ id, text, at, kind: 'task', worker: 'ada' })
    for (const p of projects) {
      p.workers.push({ id: 'ada', name: 'Ada', skin: 1, role: 'Engineer', chat: [] })
      const rows = Array.from({ length: 150 }, (_, i) =>
        marker(p.name + ' record ' + i, 'event-' + i, Date.now() - 100000 + i),
      )
      p.events = rows.slice().reverse()
      db.save(p, rows)
    }
    const c = new Coordinator(db, Object.assign(new EventEmitter(), { online: false }))
    const snapshot = { projects, online: false }
    let gate
    const reads = [],
      errors = []
    page.on('pageerror', (e) => errors.push(e.message))
    await page.route('**/*', async (route) => {
      const req = route.request()
      const path = new URL(req.url()).pathname
      if (path === '/') return route.fulfill({ contentType: 'text/html', body: '<div id="root"></div>' })
      if (path === '/api/state') return route.fulfill({ json: snapshot })
      if (path === '/relay.svg') return route.fulfill({ status: 204 })
      if (path !== '/api/action') {
        errors.push(path)
        return route.abort()
      }
      const action = req.postDataJSON()
      assert.equal(action.type, 'history')
      const result = await c.action(action)
      reads.push([action.project, result.events.length, !!result.base])
      if (gate) {
        const wait = gate
        gate = undefined
        wait.started.resolve()
        await wait.release.promise
      }
      return route.fulfill({ json: { result } })
    })
    await page.goto('https://relay.invalid/')
    await page.evaluate((s) => {
      window.EventSource = class {
        set onmessage(fn) {
          window.push = (data) => fn({ data: JSON.stringify(data) })
          window.push(s)
        }
        close() {}
      }
    }, snapshot)
    const output = await workspaceBundle({ production: true })
    await page.addStyleTag({ content: output('.css') })
    await page.addScriptTag({ content: output('.js') })
    const nav = async (name) => (await workspaceLink(page, name)).click()
    const rows = page.locator('.records .event-row')
    const shown = (text) => rows.filter({ hasText: text }).first().waitFor()
    const [sky] = projects
    const publish = async () =>
      page.evaluate(async (s) => {
        window.push(s)
        await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)))
      }, snapshot)
    const holdNext = () => {
      const wait = { started: Promise.withResolvers(), release: Promise.withResolvers() }
      gate = wait
      return wait
    }
    const append = (rows) => {
      sky.events = [...rows].reverse().concat(sky.events).slice(0, 200)
      db.save(sky, rows)
      return publish()
    }
    await nav('Activity')
    await shown('Sky record 149')
    await page.waitForFunction(
      () =>
        performance.getEntriesByType('resource').filter((e) => e.name.endsWith('/api/action')).length === 2,
    )
    await shown('Cloud record 149')
    assert.deepEqual(
      reads.slice(0, 2).map((a) => a.slice(1)),
      [
        [150, false],
        [150, false],
      ],
    )

    const at = Date.now()
    const decision = { id: 'policy', at, text: 'One review per release', decision: true, revision: 2 }
    sky.notes = [decision]
    const lookup = {
      ...marker('Release policy lookup', 'original', at + 1),
      kind: 'lookup',
      lookup: {
        project: sky.id,
        entries: [{ id: decision.id, at, revision: 2, kind: 'decision', truncated: false }],
      },
    }
    await append([lookup])
    const search = page.locator('.work input[type=search]')
    await search.fill(lookup.text)
    await rows.press('Enter')
    const receipt = page.getByRole('dialog', { name: 'Brief lookup' })
    await receipt.getByText(decision.text).waitFor()
    const burst = (start, count) =>
      Array.from({ length: count }, (_, i) =>
        marker('Build update', 'build-' + (start + i), at + 2 + start + i),
      )
    sky.notes = [{ ...decision, revision: 3, text: 'Two reviews per release', history: [decision] }]
    for (let i = 0; i < 5; i++) await append(burst(i, 1))
    assert.equal(reads.length, 2)
    await append(burst(5, 201))
    assert.ok(!sky.events.some((e) => e.id === lookup.id))
    await receipt.getByText(decision.text).waitFor()
    assert.match(await receipt.innerText(), /v2.*now v3/s)
    assert.deepEqual(reads.slice(2), [[sky.id, 207, true]])
    await page.keyboard.press('Escape')
    await receipt.waitFor({ state: 'hidden' })
    assert.equal(await search.inputValue(), lookup.text)
    assert.equal(await rows.count(), 1)
    await rows.press('Enter')
    await receipt.getByText(decision.text).waitFor()

    // A repeated head with the same timestamp must not hide a new window.
    // Hold its response while a second burst buries a conflicting receipt.
    const slow = holdNext()
    const repeated = sky.events[0]
    await append([...burst(206, 200), repeated])
    await slow.started.promise
    await append([lookup, ...burst(406, 200)])
    await publish()
    assert.equal(reads.length, 4)
    slow.release.resolve()
    await receipt.getByText('This lookup receipt is unavailable.').waitFor()
    assert.deepEqual(reads.slice(3), [
      [sky.id, 201, true],
      [sky.id, 201, true],
    ])
    assert.equal(await rows.count(), 1)

    // Never refresh from a known incomplete store. Once recovered, a reset
    // must invalidate even a previously dispatched incremental response.
    sky.storageHold = { id: 'hold', since: Date.now() }
    await publish()
    const pending = burst(606, 202)
    sky.events = pending.slice(-200).reverse()
    await publish()
    assert.equal(reads.length, 5)
    db.save(sky, pending)
    const old = holdNext()
    delete sky.storageHold
    await publish()
    await old.started.promise
    sky.events = [marker('Reset baseline', 'reset')]
    db.save(sky, sky.events, true)
    const baseline = page.waitForResponse((response) => response.url().endsWith('/api/action'))
    await publish()
    await baseline
    const obsolete = page.waitForResponse((response) => response.url().endsWith('/api/action'))
    old.release.resolve()
    await obsolete
    await page.keyboard.press('Escape')
    await search.clear()
    await shown('Reset baseline')
    await search.fill(lookup.text)
    assert.equal(await rows.count(), 0)
    assert.deepEqual(reads.slice(5), [
      [sky.id, 202, true],
      [sky.id, 1, false],
    ])
    assert.deepEqual(errors, [])
  },
)
