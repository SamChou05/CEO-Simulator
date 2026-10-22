// Opt in with node --test test/thread-history.mjs. Offline event-to-layout timings in ms.
import assert from 'node:assert/strict'
import test from 'node:test'
import { chromium } from 'playwright'
import { workspaceBundle } from './helpers/workspace-bundle.mjs'

// RELAY_THREAD_HIT=middle exercises a phrase spanning strong text and inline code.
const middle = process.env.RELAY_THREAD_HIT === 'middle'
const receiptText = 'Harbor migration receipt 0020'
function sample(total) {
  const messages = []
  const chat = Array.from({ length: total }, (_, i) => {
    const at = Date.UTC(2026, 10, 1) + i * 60000
    const id = 'row-' + i
    if (i % 50 === 20) {
      const text =
        (i === 20 ? receiptText : 'Verification pass ' + i) + ' — schema checks are green. Ready for QA.'
      messages.unshift({
        id,
        text,
        at,
        from: 'peer',
        to: 'dev',
        state: 'received',
        receivedAt: at,
        kind: 'message',
      })
      return { id, text, at, role: 'peer' }
    }
    if (i % 2 === 0)
      return {
        id,
        at,
        role: 'user',
        text:
          'Check the cache expiry migration in batch ' +
          i +
          '. Keep the API response compatible and cover missing timestamps.',
      }
    return {
      id,
      at,
      role: 'agent',
      text:
        '**Batch ' +
        i +
        '** — updated `src/cache.ts` and the expiry tests.\n\nThe fallback now accepts empty timestamps. I ran `npm test` and checked the response shape.',
    }
  })
  return {
    id: 'atlas',
    name: 'Atlas',
    cwd: '/fixture/atlas',
    branch: 'main',
    messages,
    tasks: [],
    notes: [],
    issues: [],
    events: [],
    brief: { goals: '', constraints: '', conventions: '' },
    workers: [
      { id: 'dev', name: 'Morgan', role: 'Engineer', skin: 1, chat },
      { id: 'peer', name: 'Taylor', role: 'QA', skin: 2, chat: [] },
    ],
  }
}
// Runs in the page. A snapshot changes the last reply at keydown before the edit.
function install({ project, needle, middle }) {
  window.EventSource = class {
    set onmessage(fn) {
      let tick = 0
      window.publish = () => {
        const marker = 'Latest verification update ' + ++tick
        project.workers[0].chat.at(-1).text = marker
        fn({ data: JSON.stringify({ online: true, signedIn: true, projects: [project] }) })
        return marker
      }
    }
    close() {}
  }
  window.arm = (mode) => {
    window.done = new Promise((resolve, reject) => {
      const timeout = setTimeout(() => reject(Error('Missing ' + mode)), 15000)
      function start(event) {
        const marker = mode === 'snapshot' && window.publish()
        let focus,
          previous = event.timeStamp,
          maxGap = 0
        // Insert immediately upon focus so the measurement includes deferred history.
        if (mode === 'find')
          document.addEventListener(
            'focusin',
            () => {
              focus = performance.now() - event.timeStamp
              queueMicrotask(() => document.execCommand('insertText', false, needle))
            },
            { once: true, capture: true },
          )
        function frame() {
          const now = performance.now()
          maxGap = Math.max(maxGap, now - previous)
          previous = now
          const body = document.querySelector('.panel-thread .rd-body')
          if (!body || (marker && !body.lastElementChild.textContent.includes(marker)))
            return requestAnimationFrame(frame)
          if (mode === 'find') {
            // Include promotion of the exact rendered range and its action in firstHit.
            const row = body.querySelector('.rd-find-hit')
            const action = middle ? row?.querySelector('button[title="Quote reply"]') : row
            const [range] = CSS.highlights.get('thread-find') ?? []
            const area = body.getBoundingClientRect()
            const visible = ({ left, right, top, bottom }) =>
              Math.min(area.bottom, bottom) > Math.max(area.top, top) &&
              Math.min(area.right, right) > Math.max(area.left, left)
            if (
              !action?.matches('button:enabled') ||
              !visible(action.getBoundingClientRect()) ||
              range?.toString() !== needle ||
              !row.contains(range.commonAncestorContainer) ||
              !visible(range.getBoundingClientRect())
            )
              return requestAnimationFrame(frame)
          }
          body.scrollHeight
          clearTimeout(timeout)
          const elapsed = performance.now() - event.timeStamp
          resolve(mode === 'find' ? { focus, firstHit: elapsed, maxGap } : elapsed)
        }
        requestAnimationFrame(frame)
      }
      document.addEventListener(mode === 'open' ? 'click' : 'keydown', start, { once: true, capture: true })
    })
  }
}

async function run(browser, assets, total) {
  const page = await browser.newPage({ offline: true, viewport: { width: 1280, height: 810 } })
  const errors = []
  page.on('pageerror', (e) => errors.push(e.message))
  page.setDefaultTimeout(15000)
  try {
    await page.route('**/*', (r) =>
      r.request().isNavigationRequest()
        ? r.fulfill({ contentType: 'text/html', body: '<!doctype html><div id="root"></div>' })
        : r.abort(),
    )
    await page.goto('https://relay.invalid/')
    await page.addStyleTag({ content: assets('.css') })
    const batch = total / 2 + 1
    const needle = middle ? 'Batch ' + batch + ' — updated src/cache.ts' : receiptText
    await page.evaluate(install, { project: sample(total), needle, middle })
    await page.addScriptTag({ content: assets('.js') })
    await page.waitForFunction(() => !!window.publish)
    await page.evaluate(() => window.publish())
    await page.locator('header h1').waitFor()
    await page.evaluate(() => document.fonts.ready)
    async function measure(mode, operation) {
      await page.evaluate((mode) => window.arm(mode), mode)
      await operation()
      return page.evaluate(() => window.done)
    }

    await page.keyboard.press('Control+k')
    await page.getByRole('combobox', { name: 'Search workspace' }).fill('Morgan')
    const option = page.getByRole('option').filter({ hasText: 'Morgan' }).first()
    const open = await measure('open', () => option.click())
    const panel = page.locator('.panel-thread')
    const composer = panel.getByRole('textbox', { name: 'Message Morgan' })
    const rows = await panel.locator('[data-find-row]').count()
    await composer.focus()
    const key = [],
      snapshot = []
    const draft = 'check logs'
    for (const [i, ch] of [...draft].entries()) {
      const times = i % 2 ? snapshot : key
      times.push(await measure(i % 2 ? 'snapshot' : 'key', () => page.keyboard.type(ch)))
    }
    const focused = (el) => el === document.activeElement
    assert.equal(await composer.inputValue(), draft)
    assert.ok(await composer.evaluate(focused))

    await page.keyboard.down('Control')
    const find = await measure('find', () => page.keyboard.press('f'))
    await page.keyboard.up('Control')
    assert.ok(Number.isFinite(find.focus))
    const hit = panel.locator('.rd-find-hit')
    assert.ok((await hit.innerText()).includes(needle))
    if (middle) {
      assert.equal(await hit.locator('strong').innerText(), 'Batch ' + batch)
      assert.equal(await hit.locator('code').first().innerText(), 'src/cache.ts')
      await hit.getByTitle('Quote reply').click({ trial: true })
    } else {
      const scroll = () => panel.locator('.rd-body').evaluate((el) => el.scrollTop)
      const top = await scroll()
      await hit.press('Enter')
      const receipt = page.getByRole('dialog', { name: 'Message details' })
      await receipt.getByText(needle, { exact: false }).first().waitFor()
      await receipt.getByRole('button', { name: 'Back', exact: true }).press('Enter')
      await hit.waitFor()
      assert.ok(await hit.evaluate(focused))
      assert.equal(await scroll(), top)
    }

    // Keep Find expanded and update the matching reply on every keystroke.
    const field = panel.getByRole('textbox', { name: 'Find in chat' })
    await field.fill('Latest verification')
    const findSnapshot = []
    for (const ch of ' update') {
      findSnapshot.push(await measure('snapshot', () => page.keyboard.type(ch)))
    }
    const query = 'Latest verification update'
    assert.equal(await field.inputValue(), query)
    assert.ok(await field.evaluate(focused))
    const latest = query + ' ' + (1 + snapshot.length + findSnapshot.length)
    assert.ok((await hit.innerText()).includes(latest))
    await page.keyboard.press('Escape')
    assert.ok(await composer.evaluate(focused))
    assert.equal(await composer.inputValue(), draft)
    assert.deepEqual(errors, [])
    return { rows, open, key, snapshot, findSnapshot, ...find }
  } finally {
    await page.close()
  }
}

test(
  middle
    ? 'offline Chat finds rendered Markdown midway through a long history'
    : 'offline Chat opens, edits and finds an old receipt through a long history',
  { timeout: 150000 },
  async (t) => {
    const assets = await workspaceBundle({ fonts: true, production: true })
    const browser = await chromium.launch()
    t.after(() => browser.close())
    for (const total of [500, 5000]) {
      const runs = []
      for (let i = 0; i < 3; i++) runs.push(await run(browser, assets, total))
      const medians = {}
      for (const name of ['open', 'key', 'snapshot', 'focus', 'firstHit', 'maxGap', 'findSnapshot']) {
        const values = runs.flatMap((r) => r[name]).sort((a, b) => a - b)
        medians[name] = +values[Math.floor(values.length / 2)].toFixed(1)
      }
      t.diagnostic(
        (middle ? 'thread-history middle ' : 'thread-history ') +
          JSON.stringify({ total, mounted: runs[0].rows, medians }),
      )
    }
  },
)
