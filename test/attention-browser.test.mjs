import assert from 'node:assert/strict'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { chromium } from 'playwright'
import { demo } from '../server/demo.mjs'

function project() {
  const at = Date.now() - 20 * 60_000
  const api = {
    id: 'policy',
    worker: 'Bolt',
    title: 'Define session policy',
    deps: [],
    status: 'blocked',
    at,
  }
  const question = {
    id: 'one',
    kind: 'question',
    worker: 'Bolt',
    task: 'policy',
    at,
    title: 'Keep existing login links valid?',
    reason: 'Some sign-in emails are already in flight.',
    recommendation: 'Honor the expiry printed in each email.',
  }
  return {
    id: 'relay',
    name: 'Garden',
    workers: ['Bolt', 'Nova', 'Pip', 'Atlas', 'Zed', 'Ivy', 'Sam'].map((name, skin) => ({
      id: name,
      name,
      role: 'Engineer',
      skin,
      chat: [],
    })),
    tasks: [
      api,
      { ...api, id: 'web', worker: 'Nova', title: 'Update the login page' },
      {
        ...api,
        id: 'integration',
        worker: 'Pip',
        title: 'Exercise the new login flow',
        deps: ['policy', 'web'],
        status: 'waiting',
      },
      {
        ...api,
        id: 'release',
        worker: 'Atlas',
        title: 'Verify release candidate',
        deps: ['integration'],
        status: 'waiting',
      },
      { ...api, id: 'broken', worker: 'Zed', title: 'Re-run failed checks', status: 'failed' },
    ],
    issues: [
      question,
      {
        ...question,
        id: 'two',
        worker: 'Nova',
        task: 'web',
        reason: 'The web client must handle both links.',
        recommendation: 'Support both formats during rollout.',
      },
    ],
    messages: [],
    events: [],
    notes: [{ id: 'source', at, text: 'Email previews show a 24-hour expiry.' }],
  }
}

// No Relay server, database, or provider. Bundle just the modal and a second
// hook consumer representing the sidebar. Intercept the entire browser context.
async function harness() {
  const result = await build({
    stdin: {
      loader: 'tsx',
      resolveDir: fileURLToPath(new URL('..', import.meta.url)),
      contents: `
        import { createRoot } from 'react-dom/client'
        import '@fontsource-variable/inter/index.css'
        import './src/style.css'
        import './src/workspace.css'
        import './src/themes.css'
        import Attention from './src/attention/Attention'
        import {useAttention} from './src/attention/useAttention'
        const root = createRoot(document.querySelector('.app'))
        function Sidebar({projects}) {
          const focus = useAttention(projects)
          return <output hidden>{projects.flatMap(p => p.workers.filter(w => focus.hidden(p,w)).map(w => p.id + '/' + w.id)).join(',')}</output>
        }
        const projects = ${JSON.stringify([demo(), project()])}
        window.jumps = []
        window.dispatches = []
        let active = 'relay'
        window.update = (patch, id = active) => {
          active = id
          if (patch) patch(projects[1], projects)
          const snapshot = structuredClone({projects})
          const current = snapshot.projects.find(p => p.id === active)
          root.render(<>
            <Sidebar projects={snapshot.projects}/>
            <div className="shade panel-attention"><div className="modal" role="dialog">
              <Attention snapshot={snapshot} p={current} panel={{kind:'attention'}}
                act={(...args) => window.dispatches.push(args)}
                jump={(p,panel) => window.jumps.push([p.id,panel])} />
            </div></div>
          </>)
        }
        window.update()
      `,
    },
    loader: { '.woff2': 'dataurl' },
    jsx: 'automatic',
    bundle: true,
    write: false,
    outdir: 'memory',
    define: { 'process.env.NODE_ENV': '"production"' },
  })
  const output = (ext) => result.outputFiles.find((file) => file.path.endsWith(ext)).text
  return (
    '<!doctype html><style>' +
    output('.css') +
    '</style><div class="app"></div><script>' +
    output('.js') +
    '</script>'
  )
}

async function checkScopes(page) {
  const button = (name) => page.getByRole('button', { name })
  const liveVisit = () => page.evaluate(() => localStorage.getItem('relay:attention:visit:v1'))
  const heading = page.locator('.ac-heading')
  const switchTo = async (id, label) => {
    // Only change p. A remount in the harness would mask stale view or visit state.
    await page.evaluate((next) => window.update(undefined, next), id)
    await heading.getByText(label, { exact: true }).waitFor()
  }
  await page.evaluate(() =>
    window.update((_, projects) => {
      const at = Date.now() - 60_000
      const orbit = projects[0]
      orbit.tasks.find((t) => t.worker === 'Pip').status = 'failed'
      orbit.issues.push({
        id: 'sample',
        worker: 'Nova',
        kind: 'permission',
        title: 'Allow example checks?',
        at,
      })
      orbit.notes.push({ id: 'guide', text: 'Orbit tutorial finding', at })
      const harbor = {
        id: 'harbor',
        name: 'Harbor',
        workers: [{ id: 'Sol', name: 'Sol', role: 'QA', skin: 1, chat: [] }],
        tasks: [],
        messages: [],
        events: [],
        notes: [],
        issues: ['lint', 'tests'].map((id, index) => ({
          id,
          worker: 'Sol',
          kind: 'permission',
          title: 'Allow Harbor ' + id + '?',
          at: at + index,
        })),
      }
      projects.push(harbor, {
        ...harbor,
        id: 'lesson',
        name: 'Lesson',
        demo: true,
        notes: [{ id: 'intro', text: 'Second demo finding', at }],
      })
    }),
  )
  await heading.getByText('2 repositories', { exact: true }).waitFor()
  await button(/^Needs you\s*5$/).click()
  await button(/^2 permissions$/).click()
  assert.deepEqual(await page.evaluate(() => window.jumps.at(-1)), ['harbor', { kind: 'issue', id: 'lint' }])
  await button(/Re-run failed checks/).waitFor()
  assert.doesNotMatch(await page.locator('.ac-list').innerText(), /Orbit|Lesson|Test auth flows/)
  await button(/^Threads$/).click()
  assert.equal(await page.locator('.ac-thread').count(), 8)
  await button('Settle Atlas').click()
  await button(/^Threads\s*1$/).waitFor()

  await switchTo('demo', 'Orbit · Demo')
  await button(/^Needs you\s*3$/).click()
  await button(/^1 permission$/).click()
  assert.deepEqual(await page.evaluate(() => window.jumps.at(-1)), ['demo', { kind: 'issue', id: 'sample' }])
  await page.locator('.ac-list').getByText('Test auth flows').waitFor()
  assert.doesNotMatch(await page.locator('.ac-list').innerText(), /Garden|Harbor|Lesson|Re-run failed checks/)
  await button(/^Threads$/).click()
  assert.equal(await page.locator('.ac-thread').count(), 5)
  // Both snapshots have an Atlas. Settling the live agent must leave the demo agent awake.
  await button('Snooze Atlas').click()
  await button('Settle Fern').click()
  await button(/^Threads\s*2$/).waitFor()
  await button(/^Catch up/).click()
  await button(/Orbit tutorial finding/).waitFor()
  assert.equal(await button(/Email previews|Second demo finding/).count(), 0)
  assert.equal(await liveVisit(), null)

  await switchTo('harbor', '2 repositories')
  await button(/^Threads\s*1$/).click()
  await button('Wake Atlas').click()
  await button(/^Threads$/).waitFor()
  assert.equal(await button('Wake Fern').count(), 0)
  await button(/^Catch up\s*5$/).click()
  await button(/Email previews/).waitFor()
  assert.equal(await button(/Orbit tutorial finding|Second demo finding/).count(), 0)
  const visited = await liveVisit()
  assert.ok(Number(visited) > 0)

  await switchTo('lesson', 'Lesson · Demo')
  await button(/^Catch up/).click()
  await button(/Second demo finding/).waitFor()
  await switchTo('demo', 'Orbit · Demo')
  await button(/^Threads\s*2$/).click()
  await button('Wake Atlas').waitFor()
  await button('Wake Fern').waitFor()
  await button(/^Catch up$/).click()
  await page.getByText('You’re caught up').waitFor()
  assert.equal(await liveVisit(), visited)
  await switchTo('relay', '2 repositories')
  await button(/^Threads$/).click()
  await button('Settle Atlas').waitFor()
  await button(/^Catch up$/).click()
  await page.getByText('You’re caught up').waitFor()
  assert.deepEqual(await page.evaluate(() => window.dispatches), [])
}

test('attention center in a fresh browser', async (t) => {
  let browser
  try {
    browser = await chromium.launch()
  } catch (error) {
    if (!error.message.includes("Executable doesn't exist")) throw error
    return t.skip('Install Playwright Chromium to run attention browser checks')
  }
  t.after(() => browser.close())
  const html = await harness()
  const origin = 'http://127.0.0.1:49194/'
  const context = await browser.newContext({ viewport: { width: 1180, height: 800 } })
  const errors = []
  const serve = (route) =>
    route.request().url() === origin ? route.fulfill({ contentType: 'text/html', body: html }) : route.abort()
  await context.route('**/*', serve)
  const page = await context.newPage()
  page.on('pageerror', (error) => errors.push(error.message))
  page.setDefaultTimeout(3500)
  await page.clock.install()
  await page.goto(origin)
  const button = (name) => page.getByRole('button', { name })
  const hidden = () => page.locator('output').textContent()
  const noOverflow = async () => {
    const elements = page.locator('.attention-center, .ac-list, .ac-detail, .ac-scroll, .ac-tabs')
    assert.deepEqual(
      await elements.evaluateAll((nodes) =>
        nodes.filter((n) => n.scrollWidth > n.clientWidth + 1).map((n) => n.className),
      ),
      [],
    )
  }
  await button(/Answer question/)
    .first()
    .waitFor()
  assert.equal(await button(/Answer question/).count(), 2)
  await button('4 affected tasks').click()
  assert.match(await page.locator(':focus').textContent(), /Define session policy/)
  await button(/Verify release candidate/).click()
  await button(/Answer question/)
    .last()
    .click()
  assert.deepEqual(await page.evaluate(() => window.jumps), [
    ['relay', { kind: 'task', id: 'release' }],
    ['relay', { kind: 'issue', id: 'two' }],
  ])
  await button(/Re-run failed checks/).click()
  await button('Open task').click()
  assert.deepEqual(await page.evaluate(() => window.jumps.at(-1)), ['relay', { kind: 'task', id: 'broken' }])
  await button(/^Threads/).click()
  await button('Settle Ivy').click()
  assert.equal(await hidden(), 'relay/Ivy')
  const other = await context.newPage()
  other.setDefaultTimeout(3500)
  await other.goto(origin)
  await other.getByRole('button', { name: /^Threads/ }).click()
  await other.getByRole('button', { name: 'Wake Ivy' }).click()
  await button('Settle Ivy').waitFor()
  assert.equal(await hidden(), '')
  await button('Settle Ivy').click()
  await other.getByRole('button', { name: 'Wake Ivy' }).waitFor()
  await other.close()
  await page.getByLabel('Snooze for').selectOption('15')
  await button('Snooze Sam').click()
  await page.reload()
  await button(/^Threads/).click()
  await button('Wake Ivy').waitFor()
  assert.equal(await hidden(), 'relay/Ivy,relay/Sam')
  await page.clock.fastForward(15 * 60_000 + 1)
  await button('Snooze Sam').waitFor()
  assert.equal(await hidden(), 'relay/Ivy')
  await page.evaluate(() =>
    window.update((p) => {
      const issue = {
        kind: 'permission',
        worker: 'Ivy',
        title: 'Allow this command?',
        reason: 'npm test',
        at: Date.now(),
      }
      p.issues.push({ ...issue, id: 'a' }, { ...issue, id: 'b', reason: 'npm run check' })
    }),
  )
  await button('2 permissions').waitFor()
  assert.equal(await hidden(), '')
  assert.equal(await button('Settle Ivy').count(), 0)
  await button('2 permissions').click()
  await button(/^Needs you/).click()
  await button(/Allow this command/)
    .last()
    .click()
  await button('Review request').click()
  assert.deepEqual(await page.evaluate(() => window.jumps.slice(-2)), [
    ['relay', { kind: 'issue', id: 'a' }],
    ['relay', { kind: 'issue', id: 'b' }],
  ])
  assert.deepEqual(await page.evaluate(() => window.dispatches), [])
  assert.equal(await page.evaluate(() => localStorage.getItem('relay:attention:visit:v1')), null)
  await page.evaluate(() => {
    document.documentElement.dataset.theme = 'dark'
  })
  await button(/^Catch up/).click()
  await page.getByLabel('Filter updates').selectOption('finding')
  await button(/Email previews/).click()
  assert.deepEqual(await page.evaluate(() => window.jumps.at(-1)), ['relay', { kind: 'brief', id: 'source' }])
  await page.getByLabel('Filter updates').selectOption('')
  await page.reload()
  await button(/^Catch up/).click()
  await page.getByText('You’re caught up').waitFor()
  await button('All recent').click()
  await button(/Email previews/).waitFor()
  await page.setViewportSize({ width: 340, height: 660 })
  await noOverflow()
  await button(/^Threads/).click()
  await noOverflow()
  await button(/^Needs you/).click()
  await noOverflow()
  await button(/Keep existing login links/).click()
  await button(/Answer question/)
    .first()
    .waitFor()
  await noOverflow()
  await button('All requests').click()
  await button(/Keep existing login links/).waitFor()
  await page.evaluate(() => {
    Storage.prototype.setItem = () => {
      throw new DOMException('Full', 'QuotaExceededError')
    }
  })
  await button(/^Threads/).click()
  await button('Settle Ivy').click()
  await page.getByRole('alert').waitFor()
  assert.equal(await hidden(), 'relay/Ivy')
  await page.evaluate(() =>
    window.update((p) =>
      p.workers
        .find((w) => w.id === 'Ivy')
        .chat.push({
          role: 'agent',
          text: 'Tested the rollout.',
          at: Date.now(),
          id: 'reply',
        }),
    ),
  )
  await button('Settle Ivy').waitFor()
  assert.equal(await hidden(), '')
  await t.test('changing scope isolates approvals, urgent work, quiet threads and visits', async (child) => {
    const isolated = await browser.newContext()
    child.after(() => isolated.close())
    await isolated.route('**/*', serve)
    const scoped = await isolated.newPage()
    scoped.on('pageerror', (error) => errors.push(error.message))
    scoped.setDefaultTimeout(3500)
    await scoped.goto(origin)
    await checkScopes(scoped)
  })
  assert.deepEqual(errors, [])
})
