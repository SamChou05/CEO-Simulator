import assert from 'node:assert/strict'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { chromium } from 'playwright'
import { makeProject } from '../server/store.mjs'

const studio = 'Studio: QA / β · “2”'
const memberships = {
  north: { group: '  ' + studio + '  ' },
  south: { group: studio, pin: true },
  west: { group: '__proto__', pin: true },
  east: { group: 'projects:pinned' },
}

// Agents, assignments, mission and review IDs are local to each repository.
function project(id) {
  const p = makeProject(['north', 'south'].includes(id) ? 'API' : id, '/work/' + id, 'main')
  p.id = id
  const worker = 'qa'
  const at = Date.now() - (id === 'west' ? 3600000 : 60000)
  p.workers = [{ id: worker, name: 'Ari', skin: 1, role: 'QA', chat: [] }]
  p.tasks = [{ id: 't', title: 'Test ' + id, worker, at, status: 'queued', deps: [] }]
  p.missions = [{ id: 'run', goal: 'Launch ' + id, at, steps: [{ id: 'step', task: 't' }] }]
  p.messages = [{ id: 'm', text: 'Update ' + id, task: 't', to: worker, kind: 'question', at, state: 'sent' }]
  p.events = [{ id: 'e', kind: 'task', worker, text: 'Started ' + id, at }]
  p.issues = [
    { id: 'issue', title: 'Review ' + id, worker, kind: id === 'west' ? 'permission' : 'question', at },
  ]
  p.missionSchedules = [
    {
      id: 'due',
      revision: 1,
      state: 'active',
      templateId: 'missing',
      rule: { frequency: 'once', start: '2024-01-01', time: '09:00', timeZone: 'UTC' },
      next: { date: '2024-01-01', instant: Date.UTC(2024, 0, 1, 9) },
    },
  ]
  return p
}

async function workspace(t, browser, output, width) {
  const phone = width < 700
  const page = await browser.newPage({
    offline: true,
    isMobile: phone,
    hasTouch: phone,
    viewport: { width, height: width === 320 ? 568 : 860 },
  })
  const errors = []
  t.after(async () => {
    await page.close()
    assert.deepEqual(errors, [])
  })
  page.on('pageerror', (e) => errors.push(e.message))
  page.setDefaultTimeout(4000)
  const projects = Object.keys(memberships).map(project)
  await page.route('**/*', async (route) => {
    const path = new URL(route.request().url()).pathname
    if (path === '/')
      return route.fulfill({
        contentType: 'text/html',
        body:
          '<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>' +
          output('.css') +
          '</style><body style="margin:0"><div id="root"></div><script src="/app.js"></script>',
      })
    if (path === '/app.js') return route.fulfill({ contentType: 'text/javascript', body: output('.js') })
    if (path === '/relay.svg') return route.fulfill({ status: 204 })
    if (path === '/api/state') return route.fulfill({ json: { projects, online: true, signedIn: true } })
    if (path === '/api/action') {
      const { type, project } = route.request().postDataJSON()
      if (type === 'history')
        return route.fulfill({
          json: { result: [{ id: 'past', worker: 'qa', at: 1, kind: 'task', text: 'Past ' + project }] },
        })
      errors.push(type)
    }
    errors.push(path)
    return route.abort()
  })
  await page.addInitScript(
    ({ projectViews, dark }) => {
      window.EventSource = class {
        set onmessage(listener) {
          fetch('/api/state')
            .then((r) => r.text())
            .then((data) => listener({ data }))
        }
        close() {}
      }
      if (localStorage.getItem('relay:prefs')) return
      localStorage.setItem(
        'relay:prefs',
        JSON.stringify({
          start: 'tasks',
          theme: dark ? 'dark' : 'light',
          projectViews,
          savedViews: ['tasks', 'activity'].map((page, i) => ({
            id: page,
            name: i ? 'Old checkout' : 'Only north',
            page,
            selection: i ? 'gone' : 'north',
            agent: '',
            query: '',
            filter: 'All',
          })),
        }),
      )
    },
    { projectViews: memberships, dark: width === 390 },
  )
  await page.goto('https://relay.invalid/')
  const button = (name) => page.getByRole('button', { name, exact: true })
  const select = page.getByLabel('Filter by project', { exact: true })
  const group = (name = studio) => select.selectOption({ label: name + ' · group' })
  const agent = page.getByLabel('Filter by agent', { exact: true })
  const update = (views = memberships) =>
    page.evaluate((projectViews) => {
      const key = 'relay:prefs'
      localStorage.setItem(key, JSON.stringify({ ...JSON.parse(localStorage.getItem(key)), projectViews }))
      dispatchEvent(new StorageEvent('storage', { key }))
    }, views)
  const nav = async (name) => {
    if (phone) await page.getByTitle('Show sidebar').click()
    await page.locator('nav button').filter({ hasText: name }).click()
    await page.locator('header h1').getByText(name, { exact: true }).waitFor()
  }
  const fits = async () => {
    await select.scrollIntoViewIfNeeded()
    if (phone) {
      const [a, b] = await Promise.all([select.boundingBox(), agent.boundingBox()])
      assert.ok(a.width >= 130 && Math.abs(a.y - b.y) < 1 && b.x + b.width <= width)
    }
    assert.ok(
      await select.evaluate((el) => {
        const { left, right, x, y, width, height } = el.getBoundingClientRect()
        const work = el.closest('.work')
        return (
          left >= 0 &&
          right <= innerWidth + 1 &&
          width >= 80 &&
          el.contains(document.elementFromPoint(x + width / 2, y + height / 2)) &&
          work.scrollWidth <= work.clientWidth + 1
        )
      }),
    )
  }
  const rows = page.locator('.records > .record')
  const expectRows = async (...ids) => {
    if (ids.length) await rows.nth(ids.length - 1).waitFor()
    else await rows.first().waitFor({ state: 'hidden' })
    assert.equal(await rows.count(), ids.length)
    for (const id of ids) assert.equal(await rows.filter({ hasText: ' ' + id }).count(), 1)
  }
  await select.waitFor()
  return { page, button, nav, select, agent, group, update, fits, expectRows }
}

test('project groups and pins filter work without changing global attention', async (t) => {
  let browser
  try {
    browser = await chromium.launch()
  } catch (e) {
    if (!e.message.includes("Executable doesn't exist")) throw e
    return t.skip('Install Playwright Chromium for project group tests')
  }
  t.after(() => browser.close())
  const { outputFiles } = await build({
    absWorkingDir: fileURLToPath(new URL('..', import.meta.url)),
    entryPoints: ['src/main.tsx'],
    loader: { '.woff2': 'dataurl' },
    jsx: 'automatic',
    bundle: true,
    write: false,
    outdir: 'memory',
  })
  const output = (ext) => outputFiles.find((f) => f.path.endsWith(ext)).text
  for (const width of [1440, 390, 320])
    await t.test('project filters at ' + width, async (t) => {
      const { page, button, nav, select, agent, group, update, fits, expectRows } = await workspace(
        t,
        browser,
        output,
        width,
      )
      await button('Only north').click()
      assert.equal(await select.inputValue(), 'north')
      await expectRows('north')
      await select.press('Home')
      await expectRows('north', 'south', 'west', 'east')
      await select.selectOption({ label: 'Pinned projects' })
      await expectRows('south', 'west')
      await group()
      await expectRows('north', 'south')
      await fits()
      assert.equal(await select.locator('option:checked').textContent(), studio + ' · group')
      await agent.selectOption({ label: 'API · /work/south · Ari' })
      await expectRows('south')
      await button('Queued').click()
      await page.getByRole('searchbox').fill('Test')
      await button('Save view').click()
      await page.getByLabel('View name').fill('Studio shortlist')
      await button('Save').click()
      await button('Studio shortlist').waitFor()
      await page.reload()
      await select.waitFor()
      await page.keyboard.press('Control+k')
      await page.getByRole('combobox', { name: 'Search workspace' }).fill('Studio shortlist')
      await page.getByRole('option', { name: /Studio shortlist.*Saved view/ }).click()
      await page.getByRole('button', { name: 'Studio shortlist', pressed: true, exact: true }).waitFor()
      await expectRows('south')
      // Membership changes never move the agent filter to an identically named agent.
      await update({ ...memberships, south: { pin: true } })
      await agent.locator('option:checked').getByText('Missing agent').waitFor({ state: 'attached' })
      await expectRows()
      await update({ west: memberships.west })
      await page.getByText(/Project group .* is unavailable/).waitFor()
      await expectRows()
      await button('Show all projects').press('Enter')
      await expectRows('north', 'south', 'west', 'east')
      assert.ok(await select.evaluate((el) => el === document.activeElement))
      assert.equal(await agent.inputValue(), '')
      assert.equal(await button('Queued').getAttribute('aria-pressed'), 'true')
      assert.equal(await page.getByRole('searchbox').inputValue(), 'Test')
      await button('Studio shortlist').click()
      await expectRows()
      await update()
      await expectRows('south')

      await nav('Messages')
      await group()
      await button('Filter by mission').click()
      await page.getByRole('checkbox', { name: /API · \/work\/north · Launch north/ }).waitFor()
      for (const name of ['Launch north', 'Launch west'])
        await page.getByRole('checkbox', { name: new RegExp(name) }).check()
      await page.keyboard.press('Escape')
      await expectRows('north')
      await group('__proto__')
      await expectRows('west')
      await group('projects:pinned')
      await page.getByText('No selected missions match this project group.').waitFor()
      await button('Clear mission filter').press('Enter')
      await expectRows('east')
      await select.selectOption({ label: 'Pinned projects' })
      await update({ north: { group: studio } })
      await page.getByText('No projects are pinned.').waitFor()
      await expectRows()
      await update()
      await expectRows('south', 'west')
      await fits()

      await nav('Activity')
      await button('Old checkout').click()
      await page.getByText('The selected project is unavailable.').waitFor()
      await group()
      const history = page.locator('.event-row')
      await history.filter({ hasText: 'Past north' }).waitFor()
      await history.filter({ hasText: 'Past south' }).waitFor()
      assert.equal(await history.count(), 4)
      await fits()

      await nav('Inbox')
      await group()
      await expectRows('north', 'south')
      const reviews = page.locator('.scheduled-inbox article')
      assert.equal(await reviews.count(), 2)
      assert.equal(await reviews.filter({ hasText: '/work/north' }).count(), 1)
      assert.equal(await reviews.filter({ hasText: '/work/south' }).count(), 1)
      assert.match(
        await button('Attention center').innerText(),
        /2 open decisions \(1 permission\).*2 scheduled reviews due/,
      )
      assert.match(await page.title(), /^\(4\)/)
      if (width === 1440) await page.getByLabel('4 scheduled reviews due').waitFor()
      await fits()
      await page.keyboard.press('Control+Shift+J')
      const modal = page.getByRole('dialog')
      await modal.getByText('Review west', { exact: true }).waitFor()
      await modal.getByText('/work/west', { exact: true }).waitFor()
      await page.keyboard.press('Escape')
      await expectRows('north', 'south')
      await update({})
      await page.getByText(/Project group .* is unavailable/).waitFor()
      await expectRows()
      assert.equal(await reviews.count(), 0)
      await select.press('Home')
      await expectRows('north', 'south', 'west', 'east')
      assert.equal(await reviews.count(), 4)
      assert.equal(await select.locator('optgroup').count(), 0)
      const longName = 'W'.repeat(40)
      await update({ east: { group: longName } })
      await group(longName)
      await update({})
      const warning = page.getByText(/Project group .* is unavailable/)
      await warning.waitFor()
      assert.ok(await warning.evaluate((el) => el.scrollWidth <= el.clientWidth + 1))
    })
})
