import assert from 'node:assert/strict'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { chromium } from 'playwright'

const relay = 'http://127.0.0.1:49300/'
const start = 'http://127.0.0.1:49301/orders?mode=edit#details'
const label = 'Save button'
const note = 'Edit the address and tap Save.'
const steps = '1. Open the order editor.\n2. Save changes and return to order details.'
const expected = 'The new address appears.'
const actual = 'The old address remains.'
const red = [224, 48, 32]
const blue = [24, 112, 208]
const privateData = /private-proof|iVBORw0KGgo|137,80,78,71,13,10,26,10|data:image\/|blob:/i

async function assertColor(image, color) {
  await image.waitFor()
  const pixel = await image.evaluate(async (img) => {
    await img.decode()
    const ctx = document.createElement('canvas').getContext('2d')
    ctx.drawImage(img, 0, 0)
    return [...ctx.getImageData(0, 0, 1, 1).data]
  })
  assert.ok(
    color.every((value, i) => Math.abs(pixel[i] - value) < 5),
    `Expected ${color}, saw ${pixel}`,
  )
}

async function attach(page, color, replace = false) {
  const data = await page.evaluate((rgb) => {
    const canvas = document.createElement('canvas')
    canvas.width = 64
    canvas.height = 36
    const ctx = canvas.getContext('2d')
    ctx.fillStyle = 'rgb(' + rgb.join(',') + ')'
    ctx.fillRect(0, 0, canvas.width, canvas.height)
    return canvas.toDataURL('image/png').split(',')[1]
  }, color)
  const input = page.locator('input[type=file]')
  const accept = await input.getAttribute('accept')
  assert.match(accept, /image\/png/)
  assert.match(accept, /image\/jpeg/)
  const [chooser] = await Promise.all([
    page.waitForEvent('filechooser'),
    page
      .getByRole('button', { name: replace ? 'Replace screenshot' : 'Add screenshot', exact: true })
      .click(),
  ])
  await chooser.setFiles({
    name: 'private-proof.png',
    mimeType: 'image/png',
    buffer: Buffer.from(data, 'base64'),
  })
  await assertColor(page.getByAltText('Selected screenshot', { exact: true }), color)
}

// Check actual deletion of private bytes, independently of the visible checklist.
async function expectStoredShots(page, count) {
  await page.waitForFunction(async (expectedCount) => {
    const read = (request) =>
      new Promise((resolve, reject) => {
        request.onsuccess = () => resolve(request.result)
        request.onerror = () => reject(request.error)
      })
    const db = await read(indexedDB.open('relay-preview'))
    try {
      const shots = db.transaction('screenshots').objectStore('screenshots')
      return (await read(shots.count())) === expectedCount
    } finally {
      db.close()
    }
  }, count)
}

async function harness() {
  const root = fileURLToPath(new URL('..', import.meta.url))
  const { outputFiles } = await build({
    absWorkingDir: root,
    stdin: {
      resolveDir: root,
      loader: 'tsx',
      contents: `
        import { createRoot } from 'react-dom/client'
        import { flushSync } from 'react-dom'
        import './src/style.css'
        import './src/workspace.css'
        import './src/themes.css'
        import Preview from './src/preview/Preview'
        const root = createRoot(document.querySelector('.modal'))
        window.render = (id, archived = false, tasks = []) => {
          const workers = [{id:'a',name:'Ari'}, {id:'b',name:'Bo',archived}]
          root.render(<Preview p={{id, name:id, workers, tasks}}
            panel={{kind:'preview', worker:'a'}}
            act={() => { throw new Error('Unexpected submission') }}
            open={panel => window.opened = panel} close={() => root.unmount()} />)
        }
        window.assign = assignmentVersion => {
          const attempt = {id:'run', worker:'b', turn:'one', status:'completed'}
          const task = {
            id:'fix', title:'Fix Save', at:1, worker:'b', status:'completed', assignmentVersion, attempts:[attempt]
          }
          flushSync(() => window.render('Garden', false, [task]))
        }
        window.render('Garden')
      `,
    },
    jsx: 'automatic',
    define: { 'process.env.NODE_ENV': '"production"' },
    bundle: true,
    write: false,
    outdir: 'memory',
  })
  const output = (ext) => outputFiles.find((file) => file.path.endsWith(ext)).text
  return `<!doctype html><meta name="viewport" content="width=device-width, initial-scale=1"><style>${output('.css')}</style>
    <div class="app"><div class="shade panel-preview"><div class="modal" role="dialog"></div></div></div>
    <script>${output('.js')}</script>`
}

test('manual preview checks', async (t) => {
  let browser
  try {
    browser = await chromium.launch()
  } catch (error) {
    if (!error.message.includes("Executable doesn't exist")) throw error
    return t.skip('Install Playwright Chromium to run preview check tests')
  }
  t.after(() => browser.close())
  const html = await harness()

  async function setup(t, options = {}) {
    const context = await browser.newContext({ viewport: { width: 1366, height: 810 }, ...options })
    const page = await context.newPage()
    const errors = []
    const requests = []
    context.on('weberror', (error) => errors.push(error.error().message))
    t.after(async () => {
      await context.close()
      assert.deepEqual(errors, [])
    })
    await context.route('**/*', (route) => {
      const request = route.request()
      const url = request.url()
      if (
        request.method() !== 'GET' ||
        request.postDataBuffer() ||
        privateData.test(JSON.stringify(request.headers()))
      ) {
        errors.push('Unexpected upload or request metadata')
        return route.abort()
      }
      if (url === relay) return route.fulfill({ contentType: 'text/html', body: html })
      requests.push(url)
      if (url === start.split('#')[0]) {
        return route.fulfill({ contentType: 'text/html', body: '<!doctype html><h1>Order details</h1>' })
      }
      errors.push('Unexpected request ' + url)
      return route.abort()
    })
    context.setDefaultTimeout(5000)
    await page.goto(relay)
    const button = (name) => page.getByRole('button', { name, exact: true })
    const app = page.frameLocator('iframe').frameLocator('iframe').getByText('Order details')
    const retest = button('Retest ' + label)
    async function assertNoCheck() {
      await page.getByLabel('Dev server URL').waitFor()
      const checks = button('Checks')
      if ((await checks.isVisible()) && (await checks.isEnabled())) await checks.click()
      assert.equal(await retest.count(), 0)
      assert.equal(await page.getByText(label, { exact: true }).count(), 0)
      assert.equal(await page.locator('iframe').count(), 0)
      assert.equal(requests.length, 1)
    }
    async function saveCheck(prepare) {
      await page.getByLabel('Dev server URL').fill(start)
      await button('Load').click()
      await app.waitFor()
      await button('Mobile').click()
      await button('Annotate').click()
      await button('Enter coordinates').click()
      await page.getByLabel('Label', { exact: true }).fill(label)
      await page.getByLabel('Reproduction notes').fill(note)
      await button('Save note').click()
      await page.getByLabel('Assign to').selectOption('b')
      await saveCurrentNote(prepare)
      await retest.waitFor()
      assert.equal(requests.length, 1)
    }
    async function saveCurrentNote(prepare) {
      await button('Save check for ' + label).click()
      const reproduction = page.getByLabel('Steps to reproduce')
      assert.equal(await reproduction.inputValue(), note)
      await reproduction.fill(steps)
      await page.getByLabel('Expected result').fill(expected)
      await page.getByLabel('Actual result').fill(actual)
      await prepare?.()
      await button('Save check').click()
    }
    async function reopen(count) {
      await page.reload()
      await button('Checks').click()
      await retest.waitFor()
      assert.equal(await page.getByLabel('Dev server URL').inputValue(), '')
      assert.equal(await page.locator('iframe').count(), 0)
      assert.equal(requests.length, count)
    }
    async function record(result, notes, count, prepare) {
      await retest.click()
      await button('Open preview').waitFor()
      await page.getByText(start).first().waitFor()
      assert.equal(await page.locator('iframe').count(), 0)
      assert.equal(requests.length, count)
      await button('Open preview').click()
      await app.waitFor()
      assert.equal(requests.length, count + 1)
      assert.deepEqual(await app.evaluate(() => [window.innerWidth, window.innerHeight]), [390, 844])
      await page.getByLabel('Retest notes').fill(notes)
      await prepare?.()
      await button(result).click()
      const status = page.getByText(result === 'Fail' ? 'Failed' : 'Passed', { exact: true }).first()
      await status.waitFor()
      await reopen(count + 1)
      await status.waitFor()
    }
    return { page, button, app, requests, retest, saveCheck, saveCurrentNote, assertNoCheck, reopen, record }
  }

  await t.test('isolates checks, requires consent for each retest and drafts unsent feedback', async (t) => {
    const { page, button, saveCheck, assertNoCheck, reopen, record } = await setup(t)
    await saveCheck()
    await page.evaluate(() => window.render('Orchard'))
    await page.getByText('Orchard', { exact: true }).waitFor()
    await assertNoCheck()
    await reopen(1)
    const failed = 'Still stale after refreshing.'
    await record('Fail', failed, 1)
    assert.equal(await page.evaluate(() => window.opened), undefined)
    await button('Draft feedback for ' + label).click()
    const panel = await page.evaluate(() => window.opened)
    assert.equal(panel.kind, 'task')
    assert.equal(panel.worker, 'b')
    for (const item of [
      label,
      start,
      '390 × 844',
      'x=0, y=0, width=120, height=60',
      note,
      steps,
      expected,
      actual,
      'FAIL',
      failed,
    ]) {
      assert.ok(panel.contextDraft.includes(item), 'Missing draft context: ' + item)
    }
    await record('Pass', 'Updated address survives reload.', 2)
  })

  await t.test('a phone returns to the exact check and reveals the next retest target', async (t) => {
    const { page, button, app, requests } = await setup(t, {
      viewport: { width: 320, height: 568 },
      isMobile: true,
      hasTouch: true,
    })
    const title = 'W'.repeat(80)
    const rows = Array.from({ length: 40 }, (_, i) => ({
      id: String(i),
      worker: 'b',
      expected,
      actual,
      annotation: {
        id: i + 1,
        label: title,
        url: start,
        note: note + i,
        viewport: { name: 'Mobile', width: 390, height: 844 },
        rect: { x: 10, y: 10, width: 90, height: 40 },
      },
    }))
    await page.evaluate(
      (rows) => localStorage.setItem('relay:preview:checks:Garden', JSON.stringify(rows)),
      rows,
    )
    await page.reload()
    await button('Checks').tap()
    const last = page.locator('.pv-check').last()
    const retest = last.getByRole('button', { name: 'Retest ' + title })
    // Inspect without scrolling. Playwright's visible state alone allows off-screen elements.
    const onScreen = (locator) =>
      locator.evaluate((el) => {
        const r = el.getBoundingClientRect()
        return el.parentElement.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2))
      })
    await retest.tap()
    await button('Open preview').tap()
    await app.waitFor()
    await button('Fail').tap()
    await last.locator('[data-result=fail]').waitFor()
    assert.ok(await onScreen(last.locator('.pv-check-meta')), 'verdict visible after save')
    await retest.tap()
    await button('Open preview').tap()
    await app.waitFor()
    assert.ok(await onScreen(page.locator('.pv-highlight')), 'marked area visible on reopening')
    await button('Cancel').tap()
    assert.ok(await onScreen(last.locator('.pv-check-meta')), 'same check visible after cancel')
    assert.equal(requests.length, 2)
  })

  await t.test(
    'restoring the original steps preserves links even when the tasks are unavailable',
    async (t) => {
      const { page, button, saveCheck, retest } = await setup(t)
      const steps = page.getByLabel('Steps to reproduce')
      await saveCheck(() => steps.fill(note))
      for (const id of ['earlier', 'current']) {
        await button('Draft feedback for ' + label).click()
        await page.evaluate((id) => window.opened.previewCheck.created(id), id)
      }
      await button('Edit check ' + label).click()
      await steps.fill('Temporary edit')
      const include = page.getByLabel('Include original note in feedback')
      await include.uncheck()
      await steps.fill(note)
      assert.equal(await include.count(), 0)
      await button('Save check').click()
      await retest.waitFor()
      const [saved] = await page.evaluate(() =>
        JSON.parse(localStorage.getItem('relay:preview:checks:Garden')),
      )
      assert.equal(saved.taskId, 'current')
      assert.deepEqual(saved.earlierTaskIds, ['earlier'])
      await page.getByText('Steps and results').click()
      await page.getByText('Current task unavailable · current').waitFor()
      await page.getByText('Task unavailable · earlier').waitFor()
      await button('Edit check ' + label).click()
      assert.equal(await page.getByLabel('Assign to').inputValue(), '')
      await page.getByLabel('Actual result').fill('New reproduction')
      await button('Save check').click()
      await retest.waitFor()
      assert.equal(await button('Draft feedback for ' + label).isDisabled(), true)
    },
  )

  for (const phase of ['confirmation', 'loaded retest']) {
    await t.test('restoring a changed assignment cannot revive a ' + phase, async (t) => {
      const { page, button, saveCheck, reopen, retest, requests } = await setup(t)
      await saveCheck()
      await button('Draft feedback for ' + label).click()
      await page.evaluate(() => window.opened.previewCheck.created('fix'))
      await reopen(1)
      await page.evaluate(() => window.assign('A'))
      await retest.click()
      await page.getByText('Bo · Turn one').waitFor()
      const loaded = phase === 'loaded retest'
      const marker = page.locator('.pv-highlight')
      if (loaded) {
        await button('Open preview').click()
        await page.getByRole('button', { name: 'Pass', disabled: false }).waitFor()
        await marker.waitFor()
        await page.getByLabel('Retest notes').fill('Keep this text')
      }
      const changed = page.getByText(/linked assignment changed/)
      await page.evaluate(() => window.assign('B'))
      await changed.waitFor()
      const recovery = loaded ? page.getByLabel('Unsaved notes') : button('Back to checks')
      assert.ok(await recovery.evaluate((el) => el === document.activeElement))
      assert.equal(await marker.count(), 0)
      await page.evaluate(() => window.assign('A'))
      assert.ok(await changed.isVisible())
      assert.equal(await marker.count(), 0)
      assert.equal(await button('Open preview').count(), 0)
      assert.equal(await button('Pass').count(), 0)
      assert.equal(requests.length, loaded ? 2 : 1)
      await button('Back to checks').click()
      await page.getByText('Retest due', { exact: true }).waitFor()
      assert.equal(await page.locator('[data-result]').count(), 0)
      await retest.click()
      await button('Open preview').click()
      await button('Pass').click()
      await page.locator('[data-result="pass"]').waitFor()
      assert.equal(requests.length, loaded ? 3 : 2)
    })
  }

  await t.test('Open preview checks storage before a queued change event arrives', async (t) => {
    const { page, button, saveCheck, reopen, retest, requests } = await setup(t)
    await saveCheck()
    await reopen(1)
    await retest.click()
    const open = button('Open preview')
    await open.evaluate((button) =>
      button.addEventListener('click', () => localStorage.removeItem('relay:preview:checks:Garden'), {
        capture: true,
        once: true,
      }),
    )
    await open.click()
    await page.getByText(/checklist changed in another tab/).waitFor()
    assert.equal(await page.locator('iframe').count(), 0)
    assert.equal(requests.length, 1)
  })

  await t.test('a prior load cannot enable Pass while the retest response is pending', async (t) => {
    const { page, button, saveCheck, retest, app, requests } = await setup(t)
    await saveCheck()
    await retest.click()
    await button('Open preview').click()
    await app.waitFor()
    await page.getByLabel('Retest notes').fill('Previous manual result')
    await button('Fail').click()
    await page.locator('[data-result="fail"]').waitFor()
    await retest.click()
    const url = start.split('#')[0]
    const gate = Promise.withResolvers()
    await page.route(url, async (route) => {
      await gate.promise
      await route.fallback()
    })
    try {
      await Promise.all([page.waitForRequest(url), button('Open preview').click()])
      assert.equal(requests.length, 2)
      assert.equal(await button('Pass').isDisabled(), true)
      await page.getByText(/Previous manual result/).waitFor()
    } finally {
      gate.resolve()
    }
    await app.waitFor()
    assert.equal(requests.length, 3)
    await button('Pass').click()
    await page.locator('[data-result="pass"]').waitFor()
  })

  // A highlight can be rendered but clipped by the outer scroll container.
  async function assertMobileTarget(page) {
    const target = page.locator('.pv-highlight')
    await target.waitFor()
    const area = await target.boundingBox()
    const canvas = await page.locator('.pv-canvas').boundingBox()
    assert.ok(area.x >= canvas.x && area.x + area.width <= canvas.x + canvas.width)
    assert.ok(area.y >= canvas.y && area.y + area.height <= canvas.y + canvas.height)
    const screen = await page.locator('.pv-screen').boundingBox()
    const scale = screen.width / 390
    assert.deepEqual(
      [area.x - screen.x, area.y - screen.y, area.width, area.height].map((v) => Math.round(v / scale)),
      [0, 0, 120, 60],
    )
  }

  await t.test('retesting reveals the marked area after scrolling at actual size', async (t) => {
    const { page, button, saveCheck, retest, app } = await setup(t)
    await saveCheck()
    await button('Actual size').click()
    const scrolled = await page.locator('.pv-canvas').evaluate((canvas) => {
      canvas.scrollTop = canvas.scrollHeight
      return canvas.scrollTop
    })
    assert.ok(scrolled > 80, 'The marked area should start above the visible canvas')
    await retest.click()
    await button('Open preview').click()
    await app.waitFor()
    await assertMobileTarget(page)
  })

  await t.test('saving a mobile annotation from Desktop restores its original viewport', async (t) => {
    const { page, button, saveCheck, saveCurrentNote, app, requests } = await setup(t)
    await saveCheck()
    await button('Annotate (1)').click()
    await button('Desktop').click()
    const size = () => app.evaluate(() => [window.innerWidth, window.innerHeight])
    assert.deepEqual(await size(), [1280, 800])
    await saveCurrentNote(async () => {
      assert.equal(await button('Mobile').getAttribute('aria-pressed'), 'true')
      assert.deepEqual(await size(), [390, 844])
      await assertMobileTarget(page)
    })
    assert.equal(requests.length, 1)
  })

  await t.test('a note from another start URL requires consent before restoring the target', async (t) => {
    const { page, button, saveCheck, app, requests } = await setup(t)
    await saveCheck()
    await button('Desktop').click()
    const address = page.getByLabel('Dev server URL')
    await address.fill(start.replace('#details', '#billing'))
    await button('Load').click()
    await app.waitFor()
    await button('Annotate (1)').click()
    await button('Save check for ' + label).click()
    await button('Open preview').waitFor()
    assert.equal(requests.length, 2)
    assert.equal(await page.locator('.pv-highlight').count(), 0)
    await button('Open preview').click()
    await page.getByLabel('Steps to reproduce').waitFor()
    await app.waitFor()
    assert.equal(requests.length, 3)
    assert.equal(await address.inputValue(), start)
    await assertMobileTarget(page)
  })

  await t.test('keeps screenshots private and replaces the latest retest independently', async (t) => {
    const { page, button, saveCheck, reopen, record } = await setup(t)
    const details = page.getByText('Steps and results', { exact: true })
    const before = page.getByAltText('Before screenshot', { exact: true })
    const latest = page.getByAltText('Latest retest screenshot', { exact: true })
    await saveCheck(() => attach(page, red))
    await reopen(1)
    await details.click()
    await assertColor(before, red)
    await record('Fail', 'Still stale', 1, () => attach(page, blue))
    await details.click()
    await assertColor(before, red)
    await assertColor(latest, blue)
    await page.getByText('2 images', { exact: true }).waitFor()
    assert.equal(
      await page
        .locator('.pv-comparison')
        .getByText(/^Added /)
        .count(),
      2,
    )
    const compare = button('Compare screenshots')
    await compare.click()
    const pair = page.getByRole('dialog', { name: 'Compare screenshots' })
    await pair.getByRole('slider').press('ArrowLeft')
    await assertColor(pair.locator('img').first(), red)
    await assertColor(pair.locator('img').last(), blue)
    await page.keyboard.press('Escape')
    await pair.waitFor({ state: 'hidden' })
    await button('Inspect Latest retest screenshot').click()
    const viewer = page.getByRole('dialog', { name: 'Latest retest screenshot', exact: true })
    await button('Actual size').click()
    await assertColor(viewer.locator('img'), blue)
    await page.keyboard.press('Escape')
    await viewer.waitFor({ state: 'hidden' })
    await latest.waitFor()
    await expectStoredShots(page, 2)
    await button('Draft feedback for ' + label).click()
    const draft = await page.evaluate(() => window.opened)
    assert.ok(draft.contextDraft.includes('Still stale'))
    assert.doesNotMatch(JSON.stringify(draft), privateData)
    const storage = await page.evaluate(() => ({ ...localStorage }))
    assert.doesNotMatch(JSON.stringify(storage), privateData)
    const [check] = JSON.parse(storage['relay:preview:checks:Garden'])
    for (const picture of [check.before, check.result.image]) {
      assert.deepEqual(Object.keys(picture).sort(), ['addedAt', 'id'])
    }

    await record('Pass', 'Address now persists', 2)
    await details.click()
    await assertColor(before, red)
    assert.equal(await latest.count(), 0)
    assert.equal(await compare.count(), 0)
    await expectStoredShots(page, 1)
    await button('Delete check ' + label).click()
    await button('Delete').click()
    await expectStoredShots(page, 0)
  })

  await t.test('scopes screenshots by check ID and project even when labels match', async (t) => {
    const { page, button, saveCheck, saveCurrentNote } = await setup(t)
    await saveCheck(() => attach(page, red))
    await button('Annotate (1)').click()
    await saveCurrentNote(() => attach(page, blue))
    const rows = page.locator('.pv-check')
    const before = (row) => row.getByAltText('Before screenshot', { exact: true })
    await rows.nth(1).waitFor()
    await rows.first().getByText('Steps and results').click()
    await rows.last().getByText('Steps and results').click()
    await assertColor(before(rows.first()), blue)
    await assertColor(before(rows.last()), red)
    await expectStoredShots(page, 2)

    // Simulate a project with the exact same check IDs and image metadata.
    await page.evaluate(() => {
      localStorage.setItem(
        'relay:preview:checks:Orchard',
        localStorage.getItem('relay:preview:checks:Garden'),
      )
      window.render('Orchard')
    })
    await page.getByText('Orchard', { exact: true }).waitFor()
    await button('Checks').click()
    await rows.nth(1).waitFor()
    await rows.first().getByText('Steps and results').click()
    await rows.last().getByText('Steps and results').click()
    await rows
      .getByText(/Screenshot unavailable/)
      .nth(1)
      .waitFor()
    assert.equal(await before(rows).count(), 0)
    await button('Delete check ' + label)
      .first()
      .click()
    await button('Delete').click()
    await rows.nth(1).waitFor({ state: 'detached' })
    await page.reload()
    await button('Checks').click()
    await rows.first().getByText('Steps and results').click()
    await assertColor(before(rows.first()), blue)
  })

  await t.test('rejects a corrupt PNG and still saves the check', async (t) => {
    const { page, saveCheck, reopen } = await setup(t)
    await saveCheck(async () => {
      await page.locator('input[type=file]').setInputFiles({
        name: 'private-proof.png',
        mimeType: 'image/png',
        buffer: Buffer.from('not a PNG'),
      })
      await page.locator('.pv-picker [role=alert]').waitFor()
      assert.equal(await page.locator('.pv-editor img').count(), 0)
    })
    await reopen(1)
    await page.getByText('Steps and results').click()
    await page.getByText(actual, { exact: true }).waitFor()
    assert.equal(await page.locator('.pv-check img').count(), 0)
  })

  await t.test('warns on denied IndexedDB and persists the text without the screenshot', async (t) => {
    const { page, saveCheck, reopen } = await setup(t)
    await page.evaluate(() => {
      Object.defineProperty(window, 'indexedDB', {
        get() {
          throw new DOMException('Storage denied', 'SecurityError')
        },
      })
    })
    await saveCheck(() => attach(page, red))
    await page.getByText(/Screenshot not saved/i).waitFor()
    assert.doesNotMatch(await page.evaluate(() => JSON.stringify(localStorage)), privateData)
    await reopen(1)
    await page.getByText('Steps and results').click()
    await page.getByText(actual, { exact: true }).waitFor()
    assert.equal(await page.locator('.pv-check img').count(), 0)
  })

  await t.test('keeps the original screenshot if a replacement exceeds storage quota', async (t) => {
    const { page, button, saveCheck, reopen } = await setup(t)
    await saveCheck(() => attach(page, red))
    await button('Edit check ' + label).click()
    await attach(page, blue, true)
    await page.evaluate(() => {
      IDBObjectStore.prototype.add = () => {
        throw new DOMException('Storage full', 'QuotaExceededError')
      }
    })
    await button('Save check').click()
    await page.getByText(/Screenshot not saved/i).waitFor()
    await reopen(1)
    await page.getByText('Steps and results').click()
    await assertColor(page.getByAltText('Before screenshot', { exact: true }), red)
    await expectStoredShots(page, 1)
  })

  await t.test('discards an in-flight replacement when newer evidence arrives before commit', async (t) => {
    const { page, button, saveCheck, reopen } = await setup(t)
    await saveCheck(() => attach(page, red))
    await button('Edit check ' + label).click()
    await attach(page, blue, true)
    // Interrupt the exact write boundary, before the tab receives a storage event.
    await page.evaluate(() => {
      const add = IDBObjectStore.prototype.add
      IDBObjectStore.prototype.add = function (...args) {
        const key = 'relay:preview:checks:Garden'
        const rows = JSON.parse(localStorage.getItem(key))
        rows[0].result = { status: 'pass', at: Date.now(), actual: 'Newer result' }
        localStorage.setItem(key, JSON.stringify(rows))
        return add.apply(this, args)
      }
    })
    await button('Save check').click()
    await page
      .getByText(/checklist changed in another tab/)
      .first()
      .waitFor()
    await expectStoredShots(page, 1)
    await reopen(1)
    await page.getByText('Steps and results').click()
    await page.getByText(/Newer result/).waitFor()
    await assertColor(page.getByAltText('Before screenshot', { exact: true }), red)
  })

  await t.test('limits leftover images per project even after interrupted cleanup', async (t) => {
    const { page, button, saveCheck, retest } = await setup(t)
    await saveCheck(() => attach(page, red))
    const seed = (project) =>
      page.evaluate(async (project) => {
        const db = await new Promise((resolve, reject) => {
          const request = indexedDB.open('relay-preview')
          request.onsuccess = () => resolve(request.result)
          request.onerror = () => reject(request.error)
        })
        const tx = db.transaction('screenshots', 'readwrite')
        const store = tx.objectStore('screenshots')
        for (let i = 0; i < 80; i++) store.put(new Blob(['fixture']), [project, 'old', 'before', String(i)])
        await new Promise((resolve, reject) => {
          tx.oncomplete = resolve
          tx.onabort = () => reject(tx.error)
        })
        db.close()
      }, project)
    await seed('Orchard')
    await button('Edit check ' + label).click()
    await attach(page, blue, true)
    await button('Save check').click()
    await retest.waitFor()
    await expectStoredShots(page, 81)
    await seed('Garden')
    await button('Edit check ' + label).click()
    await attach(page, red, true)
    await button('Save check').click()
    await page.getByText(/Screenshot not saved/i).waitFor()
    await page.getByText('Steps and results').click()
    await assertColor(page.getByAltText('Before screenshot', { exact: true }), blue)
    await expectStoredShots(page, 161)
  })

  await t.test('commits replacement and removal only on Save check', async (t) => {
    const { page, button, saveCheck, reopen, retest } = await setup(t)
    const edit = button('Edit check ' + label)
    const before = page.getByAltText('Before screenshot', { exact: true })
    await saveCheck(() => attach(page, red))
    await edit.click()
    await attach(page, blue, true)
    await button('Cancel').click()
    await reopen(1)
    await edit.click()
    await assertColor(before, red)
    await expectStoredShots(page, 1)
    await attach(page, blue, true)
    await button('Save check').click()
    await retest.waitFor()
    await expectStoredShots(page, 1)
    await reopen(1)
    await edit.click()
    await assertColor(before, blue)
    await button('Remove screenshot').click()
    await button('Add screenshot').waitFor()
    await expectStoredShots(page, 1)
    await button('Save check').click()
    await expectStoredShots(page, 0)
    await reopen(1)
    await page.getByText('Steps and results').click()
    assert.equal(await before.count(), 0)
  })

  await t.test('keeps an archived annotation owner unassigned until a replacement is chosen', async (t) => {
    const { page, button, saveCheck } = await setup(t)
    await saveCheck()
    await button('Annotate (1)').click()
    const owner = page.getByLabel('Assign to')
    assert.equal(await owner.inputValue(), 'b')
    await page.evaluate(() => window.render('Garden', true))
    await page.getByRole('option', { name: 'Choose an active agent' }).waitFor({ state: 'attached' })
    assert.equal(await owner.inputValue(), '')
    assert.equal(await button('Draft task (1)').isDisabled(), true)
    await button('Save check for ' + label).click()
    await page.getByLabel('Steps to reproduce').waitFor()
    assert.equal(await owner.inputValue(), '')
    await button('Cancel').click()
    await owner.selectOption('a')
    await button('Draft task (1)').click()
    assert.equal(await page.evaluate(() => window.opened.worker), 'a')
  })

  await t.test('lets the reviewer remove the original observation before drafting', async (t) => {
    const { page, button, saveCheck } = await setup(t)
    await saveCheck()
    await button('Edit check ' + label).click()
    await page.getByLabel('Include original note in feedback').uncheck()
    await button('Save check').click()
    await button('Retest ' + label).waitFor()
    await page.reload()
    await button('Checks').click()
    await button('Draft feedback for ' + label).click()
    const context = await page.evaluate(() => window.opened.contextDraft)
    assert.ok(context.includes(steps))
    assert.ok(!context.includes(note))
  })

  await t.test('requires explicit reassignment after the saved owner is archived', async (t) => {
    const { page, button, saveCheck } = await setup(t)
    await saveCheck()
    const draft = button('Draft feedback for ' + label)
    assert.equal(await draft.isEnabled(), true)
    await page.evaluate(() => window.render('Garden', true))
    await page.getByText(/choose an active agent/).waitFor()
    assert.equal(await draft.isDisabled(), true)
    await button('Edit check ' + label).click()
    await page.getByLabel('Assign to').selectOption('a')
    await button('Save check').click()
    await draft.click()
    const panel = await page.evaluate(() => window.opened)
    assert.equal(panel.kind, 'task')
    assert.equal(panel.worker, 'a')
    assert.ok(panel.contextDraft.includes(steps))
  })

  await t.test('keeps results per item and clears a verdict when the steps change', async (t) => {
    const { page, button, app, requests, retest, saveCheck } = await setup(t)
    await saveCheck()
    await button('Annotate (1)').click()
    await button('Enter coordinates').click()
    const second = '<b>Billing</b>'
    await page.getByLabel('Label', { exact: true }).fill(second)
    await page.getByLabel('Reproduction notes').fill('Open billing')
    await button('Save note').click()
    await button('Save check for ' + second).click()
    await page.getByLabel('Expected result').fill('Show address')
    await page.getByLabel('Actual result').fill('No address')
    await button('Save check').click()
    await button('Retest ' + second).waitFor()
    await page.reload()
    await button('Checks').click()
    await page.getByText(second, { exact: true }).waitFor()
    await retest.click()
    await button('Cancel').click()
    assert.equal(await page.locator('iframe').count(), 0)
    assert.equal(requests.length, 1)
    await retest.click()
    await button('Open preview').click()
    await app.waitFor()
    await button('Pass').click()
    await page.locator('[data-result="pass"]').waitFor()
    const untouched = page.getByText('Not retested', { exact: true })
    assert.equal(await untouched.count(), 1)
    await button('Draft feedback for ' + second).click()
    assert.doesNotMatch(await page.evaluate(() => window.opened.contextDraft), /PASS|Save button/)
    await button('Edit check ' + label).click()
    await page.getByLabel('Steps to reproduce').fill('Edit the name instead.')
    await button('Save check').click()
    await retest.waitFor()
    assert.equal(await untouched.count(), 2)
    await button('Delete check ' + second).click()
    await button('Delete').click()
    await button('Delete check ' + second).waitFor({ state: 'detached' })
    await page.reload()
    await button('Checks').click()
    await retest.waitFor()
    assert.equal(await button('Retest ' + second).count(), 0)
    assert.equal(requests.length, 2)
  })

  for (const phase of ['check edit', 'confirmation', 'loaded retest', 'queued pass']) {
    await t.test('restoring a check in another tab cannot revive a ' + phase, async (t) => {
      const { page, saveCheck, reopen, retest, button, requests } = await setup(t)
      await saveCheck()
      await reopen(1)
      const peer = await page.context().newPage()
      await peer.goto(relay)
      const other = (name) => peer.getByRole('button', { name, exact: true })
      await other('Checks').click()
      async function edit(value) {
        await other('Edit check ' + label).click()
        await peer.getByLabel('Actual result').fill(value)
        await other('Save check').click()
        await other('Retest ' + label).waitFor()
      }

      const editing = phase === 'check edit'
      const loaded = phase === 'loaded retest' || phase === 'queued pass'
      const notes = 'The address changed after refreshing.'
      if (editing) {
        await button('Edit check ' + label).click()
        await page.getByLabel('Actual result').fill(notes)
      } else await retest.click()
      if (loaded) {
        await button('Open preview').click()
        await page.getByRole('button', { name: 'Pass', disabled: false }).waitFor()
        await page.getByLabel('Retest notes').fill(notes)
      }
      if (phase === 'queued pass') {
        await attach(page, blue)
        // Delay acquisition, leaving the real lock free for the other tab's edits.
        await page.evaluate(() => {
          const request = navigator.locks.request.bind(navigator.locks)
          const gate = Promise.withResolvers()
          window.release = gate.resolve
          navigator.locks.request = (...args) => {
            navigator.locks.request = request
            window.queued = gate.promise.then(() => request(...args))
            return window.queued
          }
        })
        await button('Pass').click()
        await page.waitForFunction(() => !!window.queued)
      }
      const changed = page.getByText(/checklist changed in another tab/).first()
      await edit('Different observation')
      await changed.waitFor()
      await page.evaluate(() => {
        window.addEventListener('storage', () => (window.restored = true), { once: true })
      })
      await edit(actual)
      await page.waitForFunction(() => window.restored)
      if (phase === 'queued pass') {
        await page.evaluate(() => {
          window.release()
          return window.queued
        })
        await page.getByText('Saving check…').waitFor({ state: 'hidden' })
        await page.getByText(/Reattach it after reviewing/).waitFor()
        await expectStoredShots(page, 0)
      }
      const [stored] = await page.evaluate(() =>
        JSON.parse(localStorage.getItem('relay:preview:checks:Garden')),
      )
      assert.equal(stored.actual, actual)
      assert.equal(stored.result, undefined)
      assert.ok(await changed.isVisible())
      if (loaded || editing) {
        const recovery = page.getByRole('textbox', { name: 'Unsaved notes' })
        const text = await recovery.inputValue()
        for (const value of editing ? [steps, expected, notes] : [notes]) assert.ok(text.includes(value))
        assert.ok(await recovery.evaluate((el) => el.readOnly))
      }
      assert.equal(await button('Save check').count(), 0)
      assert.equal(await button('Pass').count(), 0)
      assert.equal(await button('Open preview').count(), 0)
      assert.equal(await page.locator('.pv-highlight').count(), 0)
      assert.equal(requests.length, loaded ? 2 : 1)
      await button('Back to checks').click()
      await page.getByText('Not retested', { exact: true }).waitFor()
      await retest.click()
      await button('Open preview').click()
      await button('Pass').click()
      await page.locator('[data-result="pass"]').waitFor()
      assert.equal(requests.length, loaded ? 3 : 2)
    })
  }

  await t.test('concurrent retests of one observation cannot overwrite each other', async (t) => {
    const { page, saveCheck, reopen } = await setup(t)
    await saveCheck()
    const peer = await page.context().newPage()
    await peer.goto(relay)
    await peer.getByRole('button', { name: 'Checks' }).click()
    const pass = (tab) => tab.getByRole('button', { name: 'Pass', exact: true })
    for (const tab of [page, peer]) {
      await tab.getByRole('button', { name: 'Retest ' + label }).click()
      await tab.getByRole('button', { name: 'Open preview' }).click()
      await tab.getByLabel('Retest notes').fill(tab === page ? 'First observation' : 'Stale observation')
    }
    // Queue both writes on the same original snapshot, then release them together.
    await page.evaluate(async () => {
      const held = Promise.withResolvers()
      const gate = Promise.withResolvers()
      window.release = gate.resolve
      navigator.locks.request('relay:preview:checks:Garden', () => {
        held.resolve()
        return gate.promise
      })
      await held.promise
    })
    try {
      await pass(page).click()
      await pass(peer).click()
    } finally {
      await page.evaluate(() => window.release())
    }
    await page.locator('[data-result="pass"]').waitFor()
    await peer
      .getByText(/checklist changed in another tab/)
      .first()
      .waitFor()
    await reopen(3)
    await page.getByText('Steps and results').click()
    await page.getByText(/First observation/).waitFor()
  })

  await t.test(
    'a temporary edit cannot overwrite a newer check in another tab after storage recovers',
    async (t) => {
      const { page, button, saveCheck, reopen } = await setup(t)
      await saveCheck()
      const edit = button('Edit check ' + label)
      await edit.click()
      await page.getByLabel('Actual result').fill('Temporary observation')
      await page.evaluate(() => {
        const setItem = Storage.prototype.setItem
        Storage.prototype.setItem = function (key, value) {
          if (key !== 'relay:preview:checks:Garden') return setItem.call(this, key, value)
          Storage.prototype.setItem = setItem
          throw new DOMException('Storage full', 'QuotaExceededError')
        }
      })
      await button('Save check').click()
      await page.getByText(/Checks are in memory/).waitFor()
      await edit.click()
      assert.equal(await page.getByLabel('Actual result').inputValue(), 'Temporary observation')
      await page.getByLabel('Actual result').fill('Stale retry')

      const peer = await page.context().newPage()
      await peer.goto(relay)
      const press = (name) => peer.getByRole('button', { name, exact: true }).click()
      await press('Checks')
      await press('Edit check ' + label)
      await peer.getByLabel('Actual result').fill('Newer observation')
      await press('Save check')
      await peer.getByRole('button', { name: 'Retest ' + label }).waitFor()
      await button('Save check').click()
      await page
        .getByText(/checklist changed in another tab/)
        .first()
        .waitFor()
      await reopen(1)
      await edit.click()
      assert.equal(await page.getByLabel('Actual result').inputValue(), 'Newer observation')
    },
  )

  await t.test('warns and removes orphaned screenshots when the check is only in memory', async (t) => {
    const { page, saveCheck, assertNoCheck } = await setup(t)
    await page.evaluate(() => {
      Storage.prototype.setItem = () => {
        throw new DOMException('Storage full', 'QuotaExceededError')
      }
    })
    await saveCheck(() => attach(page, red))
    await page.getByText(/Checks are in memory/).waitFor()
    await page.getByText(/Screenshot not saved/i).waitFor()
    await expectStoredShots(page, 0)
    await page.reload()
    await assertNoCheck()
  })
})
