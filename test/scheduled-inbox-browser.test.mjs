import assert from 'node:assert/strict'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { chromium } from 'playwright'

const first = Date.parse('2026-10-26T16:00:00Z')
const latest = Date.parse('2026-11-09T17:00:00Z')
const origin = 'https://relay.invalid/'

async function fixture(t) {
  let browser
  try {
    browser = await chromium.launch()
  } catch (error) {
    if (!error.message.includes("Executable doesn't exist")) throw error
    t.skip('Install Playwright Chromium for scheduled Inbox checks')
    return
  }
  t.after(() => browser.close())
  const bundle = await build({
    stdin: {
      resolveDir: fileURLToPath(new URL('..', import.meta.url)),
      loader: 'tsx',
      contents: `
        import {createRoot} from 'react-dom/client'
        import {flushSync} from 'react-dom'
        import '@fontsource-variable/inter/index.css'
        import './src/style.css'
        import './src/navigation.css'
        import './src/workspace.css'
        import './src/themes.css'
        import {colors} from './src/preferences'
        window.theme = dark => {
          document.documentElement.dataset.theme = dark ? 'dark' : 'light'
          document.documentElement.style.setProperty('--accent', colors.Violet[dark ? 1 : 0])
        }
        import {ScheduledInbox, useScheduledReviews} from './src/missions/ScheduledInbox'
        import {resolveScheduleSource} from './src/missions/scheduleSource'
        const root = createRoot(document.getElementById('root'))
        window.actions = []
        window.now = ${first} - 1
        Date.now = () => window.now
        const go = (target, p) => actions.push([target, p.id])
        function App({projects, selected, query, open}) {
          const due = useScheduledReviews(projects)
          const set = projects.filter(p => !selected || p.id === selected)
          return <section className="work"><div className="work-inner">
            <output>{due.length}</output>
            {open && <ScheduledInbox projects={set} due={due} query={query} go={go} />}
          </div></section>
        }
        const state = {open:false, projects:[]}
        window.render = patch => {
          Object.assign(state, patch)
          flushSync(() => root.render(<App {...structuredClone(state)} />))
        }
        window.setup = async () => {
          const id = 'b442bd88-a34c-4ae8-80ed-29178c4c317f'
          const step = {id:'s',worker:'w',title:'Private stage',context:'Private input',expected:'',files:'',deps:[],codeDeps:[],review:true}
          window.template = {id, name:'Release readiness',goal:'Private goal',steps:[step]}
          const raw = JSON.stringify([template])
          localStorage.setItem('relay:missions:templates:a', raw)
          const {ref} = await resolveScheduleSource('a', raw, id)
          const rule = {frequency:'weekly',start:'2026-10-26',time:'09:00',timeZone:'America/Los_Angeles'}
          const schedule = {...ref, id:'shared', state:'active', revision:1, rule, next:{date:rule.start,instant:${first}, repeated:false}}
          const project = {name:'Engine', cwd:'/projects/a', id:'a', paused:true, missionSchedules:[schedule,
            {...schedule,id:'paused',state:'paused'}, {...schedule,id:'done',state:'completed'}, {...schedule,id:'none',next:null}]}
          window.projects = [project, {...structuredClone(project),id:'b',cwd:'/projects/b'}, {...project,id:'demo',demo:true}, {id:'empty'}]
          const get = Storage.prototype.getItem
          window.reads = []
          Storage.prototype.getItem = function(key) {
            reads.push(key)
            if (window.denied) throw new Error('Storage blocked')
            return get.call(this,key)
          }
          window.hashes = 0
          const digest = crypto.subtle.digest.bind(crypto.subtle)
          crypto.subtle.digest = async (...args) => {
            window.hashes++
            if (window.hold) await new Promise(resolve => window.release = resolve)
            return digest(...args)
          }
          render({projects})
        }
      `,
    },
    loader: { '.woff2': 'dataurl' },
    jsx: 'automatic',
    bundle: true,
    write: false,
    outdir: 'memory',
    define: { 'process.env.NODE_ENV': '"production"' },
  })
  const output = (ext) => bundle.outputFiles.find((f) => f.path.endsWith(ext)).text
  const context = await browser.newContext({
    offline: true,
    isMobile: true,
    hasTouch: true,
    timezoneId: 'Asia/Tokyo',
  })
  const page = await context.newPage()
  page.setDefaultTimeout(4000)
  const unexpected = []
  page.on('pageerror', (error) => unexpected.push(error.message))
  await context.route('**/*', (route) => {
    const url = route.request().url()
    if (url === origin || url === origin + 'peer')
      return route.fulfill({
        contentType: 'text/html',
        body: '<!doctype html><meta name="viewport" content="width=device-width"><div id="root"></div>',
      })
    unexpected.push(url)
    return route.abort()
  })
  await page.goto(origin)
  await page.addStyleTag({ content: output('.css') })
  await page.addScriptTag({ content: output('.js') })
  await page.evaluate(() => setup())
  await page.evaluate(() => document.fonts.ready)
  t.after(() => assert.deepEqual(unexpected, []))
  return page
}

test('only active reminders count on clock and focus, with no background template reads', async (t) => {
  const page = await fixture(t)
  if (!page) return
  const count = page.locator('output')
  assert.equal(await count.innerText(), '0')
  await page.evaluate((instant) => {
    window.now = instant
    window.dispatchEvent(new Event('focus'))
  }, first)
  await page.waitForFunction(() => document.querySelector('output').textContent === '2')
  await page.evaluate(() => {
    window.now--
    document.dispatchEvent(new Event('visibilitychange'))
  })
  await page.waitForFunction(() => document.querySelector('output').textContent === '0')
  await page.evaluate((instant) => {
    window.now = instant
    render({})
  }, latest - 1)
  assert.equal(await count.innerText(), '2')
  assert.deepEqual(await page.evaluate(() => [reads, hashes, actions]), [[], 0, []])

  await page.evaluate(() => render({ open: true, selected: 'a' }))
  await page.getByText('Release readiness').waitFor()
  await page.getByText('Due Oct 26, 2026 through Nov 2, 2026').waitFor()
  await page.evaluate(() => {
    window.now++
    window.dispatchEvent(new Event('pageshow'))
  })
  await page.getByText('Due Oct 26, 2026 through Nov 9, 2026').waitFor()
  await page.getByText('Weekly at 09:00 · America/Los_Angeles').waitFor()
  assert.equal(await page.getByRole('article').count(), 1)
  assert.equal(await page.getByText('1 due').count(), 1)
  for (const query of ['  READiness ', 'engine', 'LOS_ANGELES', '/projects/a']) {
    await page.evaluate((query) => render({ query }), query)
    assert.equal(await page.getByRole('article').count(), 1)
  }
  await page.evaluate(() => render({ query: 'Private' }))
  assert.equal(await page.getByRole('article').count(), 0)
  assert.ok(await page.getByText('No scheduled reviews match this search.').isVisible())
  assert.deepEqual(await page.evaluate(() => [[...new Set(reads)], hashes, actions]), [
    ['relay:missions:templates:a'],
    1,
    [],
  ])
  await page.evaluate(() => {
    projects[0].missionSchedules[0].next = { date: '2026-11-16', instant: Date.parse('2026-11-16T17:00:00Z') }
    render({ projects, query: '' })
  })
  assert.equal(await count.innerText(), '1')
  assert.equal(await page.getByRole('heading').count(), 0)
})

test('project-scoped navigation, local source drift, and narrow layouts stay safe', async (t) => {
  const page = await fixture(t)
  if (!page) return
  await page.evaluate((instant) => {
    window.now = instant
    projects[1].cwd += '/' + 'checkout'.repeat(11)
    projects[1].missionSchedules[0].rule.timeZone = 'Unsupported/Zone'
    render({ open: true, projects })
  }, latest)
  const a = page.getByRole('article').filter({ hasText: '/projects/a' })
  const b = page.getByRole('article').filter({ hasText: '/projects/b' })
  await a.getByText('Release readiness').waitFor()
  await b.getByText('Workflow missing in this browser').waitFor()
  assert.match(await b.innerText(), /Confirm dates in review/)
  assert.doesNotMatch(await page.locator('body').innerText(), /Private/)
  for (const width of [320, 390, 1000]) {
    await page.setViewportSize({ width, height: 800 })
    await page.evaluate((width) => theme(width === 390), width)
    assert.ok(
      await page.locator('.scheduled-inbox').evaluate(
        (section) =>
          [section, ...section.querySelectorAll('*')].every((el) => el.scrollWidth <= el.clientWidth + 1) &&
          [...section.querySelectorAll('button')].every((button) => {
            const box = button.getBoundingClientRect()
            return box.left >= 0 && box.right <= innerWidth && box.height >= 40
          }),
      ),
      'No clipped text or actions at ' + width,
    )
  }
  assert.deepEqual(await page.evaluate(() => actions), [])
  await a.getByRole('button', { name: 'Review' }).press('Enter')
  await a.getByRole('button', { name: 'Manage' }).tap()
  // The same reminder ID in another project can advance independently.
  await page.evaluate(() => {
    projects[1].missionSchedules[0].revision = 7
    render({ projects })
  })
  await b.getByRole('button', { name: 'Review' }).tap()
  await b.getByRole('button', { name: 'Repair' }).tap()
  const review = { kind: 'missions', tab: 'scheduled', id: 'shared' }
  const manage = { ...review, tab: 'schedules' }
  assert.deepEqual(await page.evaluate(() => actions), [
    [{ ...review, scheduleRevision: 1 }, 'a'],
    [manage, 'a'],
    [{ ...review, scheduleRevision: 7 }, 'b'],
    [manage, 'b'],
  ])

  const peer = await page.context().newPage()
  await peer.goto(origin + 'peer')
  const original = await page.evaluate(() => template)
  for (const [rows, label] of [
    [[{ ...original, name: 'Unsafe replacement' }], 'Saved workflow has changed'],
    [[original, { id: original.id }], 'Multiple workflows share this ID'],
    ['{', 'Invalid saved workflow'],
    [[original], 'Release readiness'],
  ]) {
    await peer.evaluate(
      (rows) =>
        localStorage.setItem(
          'relay:missions:templates:a',
          typeof rows === 'string' ? rows : JSON.stringify(rows),
        ),
      rows,
    )
    await a.getByText(label).waitFor()
    assert.doesNotMatch(await a.innerText(), /Unsafe replacement/)
  }
  await page.evaluate(() => {
    window.denied = true
    render({})
  })
  await a.getByText('Cannot verify workflow in this browser').waitFor()
  await page.evaluate(() => {
    window.denied = false
    window.hold = true
    render({})
  })
  await page.waitForFunction(() => window.release)
  await page.evaluate(() => {
    window.hold = false
    projects[0].missionSchedules[0].fingerprint = '0'.repeat(64)
    render({ projects })
  })
  await a.getByText('Saved workflow has changed').waitFor()
  await page.evaluate(async () => {
    release()
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))
  })
  assert.doesNotMatch(await a.innerText(), /Release readiness/)
  assert.equal(await page.evaluate(() => actions.length), 4)
})
