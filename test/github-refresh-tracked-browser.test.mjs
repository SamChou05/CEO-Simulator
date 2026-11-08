import assert from 'node:assert/strict'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { chromium } from 'playwright'

const repo = 'garden/picker'
const key = 'relay:github-watch:v1:project:' + repo
const otherKeys = [key.replace('project', 'another'), key.replace(repo, 'fork/picker')]

function item(number, fresh = false, origin = repo) {
  const pr = number === 42
  const oid = 'a'.repeat(40)
  const checksState = fresh ? 'FAILURE' : 'SUCCESS'
  return {
    kind: pr ? 'pr' : 'issue',
    number,
    url: 'https://github.com/' + origin + (pr ? '/pull/' : '/issues/') + number,
    title: 'Private title ' + number,
    state: fresh && !pr ? 'CLOSED' : 'OPEN',
    author: 'private-author',
    labels: [],
    updatedAt: '2026-12-01T12:00:00Z',
    body: 'Private description',
    truncated: false,
    ...(pr && {
      base: 'main',
      head: 'private-branch',
      oid,
      checksState,
      checks: [{ name: 'Private test', state: checksState }],
      reviews: [{ author: 'private-reviewer', oid, state: 'APPROVED', body: 'Private comment' }],
      reviewDecision: 'APPROVED',
    }),
  }
}

async function bundle() {
  const { outputFiles } = await build({
    stdin: {
      loader: 'tsx',
      resolveDir: fileURLToPath(new URL('..', import.meta.url)),
      contents: `
        import { StrictMode } from 'react'
        import { createRoot } from 'react-dom/client'
        import './src/style.css'
        import './src/workspace.css'
        import './src/themes.css'
        import GitHub from './src/github/GitHub'
        import { startWatch } from './src/github/watch'
        const root = createRoot(document.querySelector('.modal'))
        const p = { id: 'project', cwd: '/fixture', name: 'Picker', workers: [{ id: 'one', name: 'Ari' }], tasks: [] }
        window.start = (seeds) => {
          for (const [key, items] of Object.entries(seeds))
            localStorage.setItem(key, JSON.stringify(items.map(item => startWatch(item, 'one'))))
          root.render(<StrictMode>
            <GitHub p={p} panel={{kind:'github'}} act={window.act} open={() => { throw Error('Unexpected draft') }}
              close={()=>root.render(null)} />
          </StrictMode>)
        }`,
    },
    bundle: true,
    write: false,
    outdir: 'memory',
    jsx: 'automatic',
  })
  return (ext) => outputFiles.find((file) => file.path.endsWith(ext)).text
}

test('manual and automatic refresh of locally tracked GitHub items', async (t) => {
  let browser
  try {
    browser = await chromium.launch()
  } catch (error) {
    if (!error.message.includes("Executable doesn't exist")) throw error
    return t.skip('Install Playwright Chromium for browser tests')
  }
  t.after(() => browser.close())
  const output = await bundle()
  const origin = 'https://relay.invalid/'
  async function fixture(t, numbers, options = {}) {
    const context = await browser.newContext({ offline: true, viewport: { width: 390, height: 844 } })
    const errors = []
    t.after(async () => {
      await context.close()
      assert.deepEqual(errors, [])
    })
    await context.route('**/*', (route) => {
      if (route.request().url() !== origin) {
        errors.push(route.request().url())
        return route.abort()
      }
      return route.fulfill({
        contentType: 'text/html',
        body: '<!doctype html><div class="shade panel-github"><div class="modal"></div></div>',
      })
    })
    async function tab(primary) {
      const page = await context.newPage()
      page.setDefaultTimeout(5000)
      page.on('pageerror', (error) => errors.push(error.message))
      await page.goto(origin)
      await page.addStyleTag({ content: output('.css') })
      await page.addScriptTag({ content: output('.js') })
      const calls = []
      const source = { repo, fresh: primary }
      await page.exposeFunction('read', (type, args) => {
        calls.push({ type, ...args })
        if (type === 'githubList') {
          const items = [18, 99].map((number) => {
            const { body, truncated, ...summary } = item(number, false, source.repo)
            return summary
          })
          return { repo: source.repo, items, truncated: true }
        }
        if (
          type !== 'githubDetail' ||
          args.repo !== repo ||
          !numbers.includes(args.number) ||
          args.kind !== item(args.number).kind
        ) {
          errors.push({ type, args })
          throw new Error('Unexpected action')
        }
        if (primary && args.number === options.fail) throw new Error('Synthetic read failure')
        const origin = primary && options.mismatch ? 'fork/picker' : source.repo
        const detail = item(args.number, source.fresh, origin)
        if (args.number === options.partial) {
          detail.truncated = true
          if (detail.kind === 'pr') detail.reviews = []
        }
        return { repo: origin, item: detail }
      })
      const seeds = primary
        ? {
            [key]: numbers.map((n) => item(n)),
            [otherKeys[0]]: [item(51)],
            [otherKeys[1]]: [item(52)],
          }
        : {}
      await page.evaluate(
        ({ seeds, hold }) => {
          window.act = async (type, args) => {
            const result = await window.read(type, args)
            if (type === 'githubDetail' && hold.includes(args.number)) {
              hold.splice(hold.indexOf(args.number), 1)
              await new Promise((resolve) => {
                window.pending = args.number
                window.release = () => {
                  delete window.pending
                  resolve()
                }
              })
            }
            return result
          }
          window.start(seeds)
        },
        { seeds, hold: primary ? options.hold || [] : [] },
      )
      const button = (name) => page.getByRole('button', { name })
      const press = (name) => button(name).click()
      const stored = () => page.evaluate((key) => JSON.parse(localStorage.getItem(key)), key)
      const wait = (number) => page.waitForFunction((n) => window.pending === n, number)
      const release = () =>
        page.evaluate(async () => {
          window.release()
          await new Promise(requestAnimationFrame)
        })
      const details = () => calls.filter((c) => c.type === 'githubDetail').map((c) => c.number)
      await press(/^Tracked/)
      return { page, press, button, stored, calls, wait, release, source, details }
    }
    return { ...(await tab(true)), other: () => tab(false) }
  }

  const monitoring = async (f) => {
    await f.page.clock.install()
    const checkbox = f.page.getByRole('checkbox', { name: /Check every 2 minutes/ })
    assert.ok(!(await checkbox.isChecked()))
    await f.page.clock.fastForward(240000)
    assert.deepEqual(f.details(), [])
    await checkbox.check()
    return checkbox
  }

  await t.test('automatic refresh is opt-in, serialized, paginated and stops when hidden', async (t) => {
    const f = await fixture(t, [18, 42, 20, 21, 22, 23], { hold: [42] })
    const checkbox = await monitoring(f)
    const tick = () => f.page.clock.fastForward(120000)
    await tick()
    await f.wait(42)
    await tick()
    assert.deepEqual(f.details(), [42])
    await f.release()
    await f.button('Refresh next').waitFor()
    assert.deepEqual(f.details(), [42, 20, 21, 22])
    await f.button(/Pull request #42.*Checks.*Passed.*Failed/).waitFor()
    assert.equal((await f.stored())[1].baseline.checksState, 'SUCCESS')
    await tick()
    await f.button('Refresh tracked').waitFor()
    assert.deepEqual(f.details(), [42, 20, 21, 22, 23, 18])
    await f.page.evaluate(() => {
      Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true })
      document.dispatchEvent(new Event('visibilitychange'))
    })
    await tick()
    assert.ok(!(await checkbox.isChecked()))
    assert.equal(f.details().length, 6)
  })

  await t.test('automatic failure stops the queue and requires fresh consent', async (t) => {
    const f = await fixture(t, [42, 21], { fail: 42 })
    const checkbox = await monitoring(f)
    await f.page.clock.fastForward(120000)
    await f.page.getByText(/Automatic refresh stopped/).waitFor()
    assert.ok(!(await checkbox.isChecked()))
    await f.page.clock.fastForward(480000)
    assert.deepEqual(f.details(), [42])
  })

  await t.test('a changed origin stops monitoring before the next read', async (t) => {
    const f = await fixture(t, [42, 21], { mismatch: true })
    const before = await f.stored()
    const checkbox = await monitoring(f)
    await f.page.clock.fastForward(120000)
    await f.page.getByText(/Repository or item changed/).waitFor()
    assert.ok(await checkbox.isDisabled())
    await f.page.clock.fastForward(240000)
    assert.deepEqual(f.details(), [42])
    assert.deepEqual(await f.stored(), before)
  })

  await t.test(
    'turning off monitoring ignores late responses and waits for the pending read to settle',
    async (t) => {
      const f = await fixture(t, [42, 21], { hold: [42] })
      const before = await f.stored()
      const checkbox = await monitoring(f)
      await f.page.clock.fastForward(120000)
      await f.wait(42)
      await checkbox.uncheck()
      await f.page.getByText(/Cancelled/).waitFor()
      assert.ok(await checkbox.isDisabled())
      assert.ok(await f.button('Refresh tracked').isDisabled())
      await f.release()
      await f.page.clock.fastForward(240000)
      assert.deepEqual(f.details(), [42])
      assert.deepEqual(await f.stored(), before)
    },
  )

  await t.test('checks off-page items first in bounded batches and isolates read failures', async (t) => {
    const f = await fixture(t, [18, 42, 20, 21, 22, 23], { fail: 20, partial: 22 })
    assert.deepEqual(f.calls, [{ type: 'githubList', state: 'open' }])
    await f.button('Refresh tracked').press('Enter')
    await f.button('Refresh next').waitFor()
    assert.deepEqual(f.details(), [42, 20, 21, 22])
    await f.page.getByText(/3 checked/).waitFor()
    await f.page.getByText(/1 failed/).waitFor()
    await f.button(/Issue #20.*Refresh failed/).waitFor()
    await f.button(/Issue #22.*Partial read/).waitFor()
    await f.button(/Pull request #42.*Checks.*Passed.*Failed/).waitFor()
    await f.button(/Issue #21.*Status.*Open.*Closed/).waitFor()
    const rows = await f.stored()
    assert.equal(rows.find((w) => w.number === 20).current, undefined)
    assert.equal(rows.find((w) => w.number === 42).baseline.checksState, 'SUCCESS')
    assert.ok(
      await f.page.locator('.gh-scroll:visible').evaluate((el) => el.scrollWidth <= el.clientWidth + 1),
    )
    await f.press('Refresh next')
    await f.button('Refresh tracked').waitFor()
    assert.deepEqual(f.details(), [42, 20, 21, 22, 23, 18])
    assert.equal(f.calls.length, 7)
    const saved = await f.page.evaluate(() => ({ ...localStorage }))
    assert.doesNotMatch(JSON.stringify(saved), /private|github\.com|synthetic read failure/i)
    for (const foreign of otherKeys) assert.ok(!JSON.parse(saved[foreign])[0].current)
  })

  await t.test('cancelling stops the queue and ignores a late response', async (t) => {
    const f = await fixture(t, [42, 20, 21], { hold: [20] })
    await f.press('Refresh tracked')
    await f.wait(20)
    await f.page.getByText(/Checking #20.*2 of 3/).waitFor()
    assert.deepEqual(f.details(), [42, 20])
    await f.press('Cancel refresh')
    await f.page.getByText(/Cancelled/).waitFor()
    const saved = await f.stored()
    assert.equal(saved[0].current.checksState, 'FAILURE')
    await f.release()
    await f.button('Refresh next').waitFor()
    assert.deepEqual(f.details(), [42, 20])
    assert.deepEqual(await f.stored(), saved)
    await f.press('Refresh next')
    await f.button('Refresh tracked').waitFor()
    assert.deepEqual(f.details(), [42, 20, 20, 21])
    assert.equal((await f.stored())[1].current.state, 'CLOSED')
  })

  await t.test('opening an item discards an older in-flight tracked read of the same PR', async (t) => {
    const f = await fixture(t, [42, 20], { hold: [42] })
    const before = await f.stored()
    await f.press('Refresh tracked')
    await f.wait(42)
    f.source.fresh = false
    await f.press(/Pull request #42/)
    await f.button('Mark reviewed').waitFor()
    await f.release()
    await f.press('Back to list')
    assert.deepEqual(await f.stored(), before)
    assert.deepEqual(f.details(), [42, 42])
  })

  await t.test('a second tab can mark a PR reviewed and remove both active and queued issues', async (t) => {
    const f = await fixture(t, [42, 20, 21, 22], { hold: [42, 20] })
    const other = await f.other()
    await other.press(/Pull request #42/)
    await other.button('Mark reviewed').waitFor()
    await f.press('Refresh tracked')
    await f.wait(42)
    await other.press('Mark reviewed')
    await other.page.getByText(/Marked reviewed/).waitFor()
    const [marked] = await other.stored()
    assert.equal(marked.reviewed.checksState, 'SUCCESS')
    await f.release()
    await f.wait(20)
    await other.press('Back to list')
    await other.press('Stop tracking #20')
    await other.press('Stop tracking #21')
    await f.button('Stop tracking #21').waitFor({ state: 'hidden' })
    await f.release()
    await f.page.getByText(/3 skipped/).waitFor()
    assert.deepEqual(f.details(), [42, 20, 22])
    const rows = await f.stored()
    assert.deepEqual(
      rows.map((w) => w.number),
      [42, 22],
    )
    assert.deepEqual(rows[0], marked)
    assert.equal(rows[1].current.state, 'CLOSED')
  })

  await t.test('removing and re-tracking an identical PR invalidates its in-flight read', async (t) => {
    const f = await fixture(t, [42], { hold: [42] })
    const other = await f.other()
    await other.press(/Pull request #42/)
    await other.button('Stop tracking').waitFor()
    const before = await f.stored()
    await f.press('Refresh tracked')
    await f.wait(42)
    await other.press('Stop tracking')
    await f.page.getByText('No tracked items').waitFor()
    await other.press('Track locally')
    await f.button('Stop tracking #42').waitFor()
    assert.deepEqual(await f.stored(), before)
    await f.release()
    await f.button('Refresh tracked').waitFor()
    assert.deepEqual(await f.stored(), before)
  })

  await t.test('partial PR details keep the last complete review fingerprint', async (t) => {
    const f = await fixture(t, [42], { partial: 42 })
    const [original] = await f.stored()
    await f.press('Refresh tracked')
    await f.button(/Pull request #42.*Partial read/).waitFor()
    const [updated] = await f.stored()
    assert.equal(updated.current.checksState, 'FAILURE')
    assert.equal(updated.current.reviewsHash, original.baseline.reviewsHash)
  })

  await t.test(
    'a quota failure keeps later reads in the tab and respects a concurrent removal',
    async (t) => {
      const f = await fixture(t, [42, 20, 21], { hold: [21] })
      const other = await f.other()
      await f.page.evaluate(() => {
        Storage.prototype.setItem = () => {
          throw new DOMException('Storage full', 'QuotaExceededError')
        }
      })
      await f.press('Refresh tracked')
      await f.wait(21)
      await f.button(/Issue #20.*Status.*Open.*Closed/).waitFor()
      await f.page.getByText(/Browser storage is unavailable/).waitFor()
      await other.press('Stop tracking #21')
      await other.button('Stop tracking #21').waitFor({ state: 'hidden' })
      await f.release()
      await f.page.getByText(/1 skipped/).waitFor()
      const saved = await f.stored()
      assert.deepEqual(
        saved.map((row) => row.number),
        [42, 20],
      )
      assert.ok(saved.every((row) => !row.current))
      await f.press('Use saved tracking')
      await f.button('Stop tracking #21').waitFor({ state: 'hidden' })
      await f.button(/Issue #20.*Status.*Open.*Closed/).waitFor()
      await f.page.getByText(/Browser storage is unavailable/).waitFor()
      assert.deepEqual(await f.stored(), saved)
    },
  )

  await t.test('a mismatched origin halts the batch before the next item', async (t) => {
    const f = await fixture(t, [42, 20], { mismatch: true })
    const before = await f.stored()
    await f.press('Refresh tracked')
    await f.page.getByText(/Repository or item changed/i).waitFor()
    await f.page.getByRole('button', { name: 'Refresh tracked', disabled: true }).waitFor()
    assert.deepEqual(f.details(), [42])
    await f.press('Refresh from GitHub')
    await f.page.getByRole('button', { name: 'Refresh tracked', disabled: false }).waitFor()
    assert.deepEqual(
      f.calls.map((call) => call.type),
      ['githubList', 'githubDetail', 'githubList'],
    )
    assert.deepEqual(await f.stored(), before)
  })

  await t.test('switching origins through the list refresh discards the old batch', async (t) => {
    const f = await fixture(t, [42, 20], { hold: [42] })
    const before = await f.stored()
    await f.press('Refresh tracked')
    await f.wait(42)
    f.source.repo = 'fork/picker'
    await f.press('Refresh from GitHub')
    await f.button('Stop tracking #52').waitFor()
    await f.release()
    assert.deepEqual(await f.stored(), before)
    assert.deepEqual(f.details(), [42])
  })
})
