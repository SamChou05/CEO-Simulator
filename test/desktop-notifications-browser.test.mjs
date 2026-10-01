import assert from 'node:assert/strict'
import test from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { chromium } from 'playwright'
import { workspaceBundle } from './helpers/workspace-bundle.mjs'
import { rankedDecisions, decisionGroups, answerScope } from '../src/attention/decisions.mjs'
import { workGate } from '../src/attention/workGate.mjs'
import { attentionSignals } from '../src/attention/signals.mjs'
import { assignmentVersion } from '../server/assignment-version.mjs'
import { missionVersion } from '../server/missions/authority.mjs'
import { moveBriefAlerts } from '../server/move-brief-gate.mjs'
import { briefReceipt } from '../server/project-brief.mjs'
import { guidanceGroups } from '../src/attention/guidanceGroups.mjs'
import { makeProject } from '../server/store.mjs'

function project(id) {
  return {
    ...makeProject('Secret ' + id, '/private/' + id, 'main'),
    id,
    workers: [{ id: 'owner', name: 'Private Agent', role: 'Developer', skin: 1, chat: [] }],
  }
}
function holdGuidance(p, revisions, grouped = 2) {
  p.briefRevision = 3
  p.workers.push({ ...p.workers[0], id: 'source', name: 'Sender' })
  for (const w of p.workers) w.missionVersion = missionVersion(p, w, {})
  p.tasks = revisions.map((revision, index) => {
    const attempt = 'prior-' + index
    const task = {
      id: 'draft-' + index,
      title: p.id + ' draft ' + index,
      worker: 'owner',
      status: 'waiting',
      deps: [],
      at: 1,
      attempts: [{ id: attempt, worker: 'source', status: 'failed', startedAt: 1, endedAt: 2, cwd: p.cwd }],
      moveNote: {
        worker: 'owner',
        attempt,
        holdForBrief: true,
        previewMatched: true,
        atMove: { revision, decisions: [] },
      },
    }
    return { ...task, assignmentVersion: assignmentVersion(task) }
  })
  p.issues = moveBriefAlerts(p)
  assert.equal(guidanceGroups(p).size, grouped)
}

const issue = (id, kind = 'question') => ({ id, kind, title: 'Private /work/' + id, worker: 'owner', at: 1 })
const toggle = (page, name = 'Notify me when a live project needs input') =>
  page.getByRole('switch', { name, exact: true })
async function settings(page) {
  if (!(await page.locator('aside .connection').isVisible())) await page.getByTitle('Show sidebar').click()
  await page.locator('aside .connection').click()
  await page.getByRole('heading', { name: 'Notifications' }).waitFor()
}

const projectChoice = (page, name) =>
  page.getByRole('combobox', { name: 'Desktop alerts for ' + name, exact: true })
async function projectSettings(page) {
  await settings(page)
  const summary = page.locator('summary').filter({ hasText: 'Project alerts' })
  await summary.press('Enter')
  return summary
}

async function holdNextClaim(page) {
  await page.evaluate(() => {
    const request = navigator.locks.request.bind(navigator.locks)
    navigator.locks.request = (key, options, callback) =>
      new Promise((resolve) => {
        window.release = () => {
          navigator.locks.request = request
          resolve(
            request(key, options, (lock) => {
              window.settled = true
              return callback(lock)
            }),
          )
        }
      })
  })
}

test('desktop notices use only fresh, live, project-scoped issues', async (t) => {
  let browser
  try {
    browser = await chromium.launch()
  } catch (error) {
    if (!error.message.includes("Executable doesn't exist")) throw error
    return t.skip('Install Playwright Chromium for desktop notification checks')
  }
  t.after(() => browser.close())
  const output = await workspaceBundle({ fonts: true })
  const html =
    '<!doctype html><meta name="viewport" content="width=device-width"><style>' +
    output('.css') +
    '</style><div id="root"></div><script src="/app.js"></script>'
  async function fixture(t, { permission = 'granted', enabled = false, width = 1220 } = {}) {
    const context = await browser.newContext({
      offline: true,
      viewport: { width, height: 780 },
      isMobile: width < 700,
    })
    const pages = [],
      errors = []
    t.after(async () => {
      await context.close()
      assert.deepEqual(errors, [])
    })
    context.setDefaultTimeout(4000)
    await context.route('**/*', (route) => {
      const path = new URL(route.request().url()).pathname
      if (path === '/') return route.fulfill({ contentType: 'text/html', body: html })
      if (path === '/app.js') return route.fulfill({ contentType: 'text/javascript', body: output('.js') })
      if (path === '/relay.svg') return route.fulfill({ status: 204 })
      errors.push(path)
      return route.abort()
    })
    await context.addInitScript(
      ({ permission, enabled }) => {
        if (enabled && !localStorage.getItem('relay:alerts')) localStorage.setItem('relay:alerts', 'on')
        window.EventSource = class {
          constructor() {
            window.publish = (projects, lastEventId) =>
              this.onmessage({
                lastEventId,
                data: JSON.stringify({ projects, online: true, signedIn: true }),
              })
            window.disconnect = () => this.onerror()
          }
          close() {}
        }
        window.notices = []
        window.prompts = 0
        window.Notification =
          permission === 'unsupported'
            ? undefined
            : class {
                static permission = permission
                static async requestPermission() {
                  window.prompts++
                  return (this.permission = 'denied')
                }
                constructor(title, options) {
                  this.title = title
                  this.options = options
                  window.notices.push(this)
                }
                set onclick(fn) {
                  if (fn) this.saved = fn
                }
                close() {
                  this.closed = true
                }
              }
      },
      { permission, enabled },
    )
    const tab = async () => {
      const page = await context.newPage()
      pages.push(page)
      page.on('pageerror', (error) => errors.push(error.message))
      await page.goto('https://relay.invalid/')
      await page.waitForFunction(() => !!window.publish)
      return page
    }
    const publish = async (projects, targets = pages, cursor) => {
      await Promise.all(
        targets.map(async (page) => {
          await page.evaluate(({ data, cursor }) => window.publish(data, cursor), { data: projects, cursor })
          await page.locator('header h1').waitFor()
          await page.evaluate(
            () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
          )
        }),
      )
    }
    const read = async () =>
      (
        await Promise.all(
          pages.map((page, n) =>
            page.evaluate(
              (tab) =>
                window.notices.map(({ title, options, closed }, i) => ({
                  tab,
                  i,
                  title,
                  ...options,
                  closed,
                })),
              n,
            ),
          ),
        )
      ).flat()
    async function count(n) {
      let rows = await read()
      for (let i = 0; i < 80 && rows.length < n; i++) {
        await delay(20)
        rows = await read()
      }
      assert.equal(rows.length, n, JSON.stringify(rows))
      return rows
    }
    const click = async ({ tab, i }) => pages[tab].evaluate((index) => window.notices[index].saved(), i)
    return { tab, pages, publish, count, click }
  }

  await t.test(
    'simultaneous guidance holds share one notice per project without hiding other requests',
    async (t) => {
      const { tab, publish, count, click } = await fixture(t, { enabled: true })
      const page = await tab()
      const a = project('alpha'),
        b = project('beta')
      await publish([a, b])
      holdGuidance(a, [1, 1, 2])
      // The second request blocks more work, so it owns the click even
      // when the first one appears earlier in the snapshot.
      a.tasks.push({
        id: 'collect',
        title: 'Collect drafts',
        worker: 'owner',
        status: 'waiting',
        deps: ['draft-1'],
        at: 2,
      })
      holdGuidance(b, [1, 1])
      a.issues.push(issue('approval', 'permission'))
      await publish([a, b])
      const notices = await count(4)
      const grouped = notices.filter((n) => n.body === 'Shared guidance changed for 2 tasks.')
      assert.deepEqual(grouped.map((n) => n.title).sort(), [
        'Secret alpha needs your input',
        'Secret beta needs your input',
      ])
      assert.ok(notices.some((n) => n.body === a.issues[2].title))
      assert.ok(notices.some((n) => n.body === a.issues[3].title))
      assert.equal(new Set(notices.map((n) => n.tag)).size, 4)

      const alpha = grouped.find((n) => n.title.startsWith(a.name))
      const beta = grouped.find((n) => n.title.startsWith(b.name))
      const task = page.getByRole('dialog', { name: 'Task details' })
      await click(alpha)
      await task.getByRole('heading', { name: a.tasks[1].title, exact: true }).waitFor()
      await page.keyboard.press('Escape')
      await click(alpha)
      assert.equal(await page.getByRole('dialog').count(), 0)

      // Resolving the primary must not replay the other member as a new alert.
      const first = b.tasks[0]
      first.moveNote.confirmedBrief = briefReceipt(b)
      first.assignmentVersion = assignmentVersion(first)
      first.status = 'queued'
      b.issues = moveBriefAlerts(b)
      await publish([a, b])
      assert.ok((await count(4))[beta.i].closed)
      await click(beta)
      assert.equal(await page.getByRole('dialog').count(), 0)
      b.issues = []
      await publish([a, b])
      await click(beta)
      assert.equal(await page.getByRole('dialog').count(), 0)
      await count(4)
    },
  )

  for (const total of [2, 3]) {
    await t.test('a delayed tab alerts only the unseen holds in a cluster of ' + total, async (t) => {
      const { tab, pages, publish, count, click } = await fixture(t, { enabled: true })
      const a = await tab(),
        b = await tab()
      const p = project('delayed')
      await publish([p])
      holdGuidance(p, Array(total).fill(1), total)
      await publish([{ ...p, tasks: p.tasks.slice(0, 1), issues: p.issues.slice(0, 1) }], [a])
      const [first] = await count(1)
      assert.equal(first.body, p.issues[0].title)
      await a.close()
      pages.shift() // Read only the surviving tab after the first lock is released.

      await publish([p])
      const [remaining] = await count(1)
      assert.equal(remaining.body, total === 2 ? p.issues[1].title : 'Shared guidance changed for 2 tasks.')
      await click(remaining)
      await b
        .getByRole('dialog', { name: 'Task details' })
        .getByRole('heading', {
          name: p.tasks[1].title,
          exact: true,
        })
        .waitFor()
      await publish([p])
      await count(1)
    })
  }

  await t.test('a replacement seen only by another tab retires the original guidance notice', async (t) => {
    const { tab, publish, count, click } = await fixture(t, { enabled: true })
    const a = await tab(),
      b = await tab()
    const p = project('replaced')
    await publish([p])
    holdGuidance(p, [1, 1])
    await publish([p], [a])
    const [notice] = await count(1)
    assert.equal(notice.body, 'Shared guidance changed for 2 tasks.')
    await publish([p], [b])
    await count(1)

    for (const task of p.tasks) {
      task.title += ' revised'
      task.assignmentVersion = assignmentVersion(task)
    }
    p.issues = moveBriefAlerts(p)
    await publish([p], [b])
    await a.waitForFunction(() => window.notices[0].closed)
    await click(notice)
    assert.equal(await a.getByRole('dialog').count(), 0)
  })

  await t.test('private grouped notices hide the count and retire stale clicks across tabs', async (t) => {
    const { tab, publish, count, click, pages } = await fixture(t, { enabled: true })
    const page = await tab()
    await page.evaluate(() => localStorage.setItem('relay:alerts:hidden', 'on'))
    await tab()
    const p = project('hidden')
    await publish([p])
    holdGuidance(p, [1, 1])
    await publish([p])
    await publish([p])
    const [notice] = await count(1)
    assert.equal(notice.title, 'Relay')
    assert.equal(notice.body, 'Open your Inbox to review a new request.')
    assert.doesNotMatch(notice.tag, /hidden|draft|move-brief|owner/)
    p.issues = []
    await publish([p])
    assert.ok((await count(1))[0].closed)
    await click(notice)
    assert.equal(await pages[notice.tab].getByRole('dialog').count(), 0)
  })

  await t.test('a private shared guidance alert and Inbox open the exact handoff', async (t) => {
    const { tab, publish, count, click } = await fixture(t, { enabled: true })
    const page = await tab()
    await page.evaluate(() => localStorage.setItem('relay:alerts:hidden', 'on'))
    const p = project('private')
    const task = {
      id: 'stage:2',
      title: 'Prepare release',
      status: 'queued',
      worker: 'owner',
      deps: [],
      at: 1,
    }
    p.tasks = [{ ...task, id: 'other', title: 'Unrelated task' }, task]
    await publish([p])
    p.issues = [
      {
        ...issue('move-brief:' + task.id, 'decision change'),
        task: task.id,
        title: 'Review shared guidance for ' + task.title,
      },
    ]
    await publish([p])
    const [notice] = await count(1)
    assert.equal(notice.title, 'Relay')
    assert.equal(notice.body, 'Open your Inbox to review a new request.')
    assert.doesNotMatch(notice.tag, /private|owner|move-brief|stage/)
    const target = page
      .getByRole('dialog', { name: 'Task details' })
      .getByRole('heading', { name: task.title })
    await click(notice)
    await target.waitFor()
    await page.keyboard.press('Escape')
    await page
      .getByRole('navigation')
      .getByRole('button', { name: /^Inbox/ })
      .click()
    await page.locator('.decision-row').filter({ hasText: 'shared guidance changed' }).click()
    await target.waitFor()
  })

  await t.test('keyboard project limits survive reorder and reload on a narrow screen', async (t) => {
    const { tab, publish } = await fixture(t, { width: 360, permission: 'default' })
    const page = await tab()
    const [a, b, c] = ['client', 'docs', 'api'].map((id) => ({ ...project(id), name: 'Harbor' }))
    b.cwd = a.cwd
    c.cwd += '/' + 'long-path'.repeat(8)
    const demo = { ...project('training'), demo: true }
    await publish([a, b, c, demo])
    const summary = await projectSettings(page)
    const first = projectChoice(page, 'Harbor · client')
    const other = projectChoice(page, 'Harbor · ' + c.cwd)
    assert.equal(await page.getByRole('combobox', { name: /Desktop alerts for/ }).count(), 3)
    await summary.press('Tab')
    assert.ok(await first.evaluate((el) => el === document.activeElement))
    await first.press('End')
    await other.press('ArrowDown')
    assert.equal(await first.inputValue(), 'off')
    assert.equal(await other.inputValue(), 'important')
    assert.match(await summary.innerText(), /2 customized/)
    assert.ok(await page.locator('.pref-content').evaluate((el) => el.scrollWidth <= el.clientWidth + 1))
    assert.equal(await page.evaluate(() => window.prompts), 0)
    a.name = 'Client'
    await publish([b, c, a])
    assert.equal(await projectChoice(page, 'Client').inputValue(), 'off')
    await page.evaluate(() =>
      localStorage.setItem(
        'relay:prefs',
        JSON.stringify({
          theme: 'dark',
          projectViews: { client: { label: 'Mobile' } },
        }),
      ),
    )
    await page.reload()
    await page.waitForFunction(() => !!window.publish)
    await publish([c, a, b])
    await projectSettings(page)
    const renamed = projectChoice(page, 'Mobile')
    assert.equal(await renamed.inputValue(), 'off')
    await renamed.press('Home')
    assert.equal(await renamed.inputValue(), 'default')
    assert.equal(await page.evaluate(() => localStorage.getItem('relay:alerts:project:client')), null)
    assert.equal(await other.inputValue(), 'important')
    assert.equal(await page.evaluate(() => window.prompts), 0)
  })

  await t.test(
    'project limits narrow global selection and never alter Inbox, opt-in or privacy',
    async (t) => {
      const { tab, publish, count } = await fixture(t, { enabled: true })
      const page = await tab()
      const [main, side, quiet] = ['main', 'side', 'quiet'].map(project)
      const projects = [main, side, quiet]
      await publish(projects)
      await projectSettings(page)
      const blockers = projectChoice(page, side.name)
      const muted = projectChoice(page, quiet.name)
      await blockers.selectOption('important')
      await muted.selectOption('off')
      for (const p of projects) {
        p.tasks = [{ id: 'build', title: 'Build', worker: 'owner', status: 'blocked', deps: [], at: 1 }]
        p.issues = [{ ...issue('review', 'review'), task: 'build' }]
      }
      side.issues.push(issue('decision'))
      quiet.issues.push(issue('permission', 'permission'))
      await publish(projects)
      assert.deepEqual(
        (await count(2)).map((n) => n.title).sort(),
        [main, side].map((p) => p.name + ' needs your input'),
      )
      assert.match(await page.title(), /^\(5\)/)
      await toggle(page, 'Hide details').check()
      side.tasks.push({ ...side.tasks[0], id: 'test', status: 'waiting', codeDeps: ['build'] })
      await publish(projects)
      assert.equal((await count(3))[2].title, 'Relay')
      await toggle(page, 'Only blockers and decisions').check()
      await blockers.selectOption('default')
      side.issues.push(issue('routine', 'review'), issue('approval', 'permission'))
      await publish(projects)
      const last = (await count(4))[3]
      assert.equal(last.body, 'Open your Inbox to review a new request.')
      await toggle(page).uncheck()
      await muted.selectOption('default')
      quiet.issues.push(issue('off'))
      await publish(projects)
      await toggle(page).check()
      await publish(projects)
      assert.ok((await count(4)).every((n) => n.closed))
      assert.match(await page.title(), /^\(8\)/)
    },
  )

  await t.test(
    'another tab can mute one same-name project without replaying queued alerts on reset',
    async (t) => {
      const { tab, publish, count, click } = await fixture(t, { enabled: true })
      const owner = await tab(),
        editor = await tab()
      const [a, b] = ['client', 'server'].map((id) => ({ ...project(id), name: 'Harbor' }))
      await publish([a, b])
      await projectSettings(owner)
      await projectSettings(editor)
      const choice = projectChoice(editor, 'Harbor · ' + a.cwd)
      a.issues.push({ ...issue('same'), title: 'Client request' })
      b.issues.push({ ...issue('same'), title: 'Server request' })
      await publish([a, b], [owner])
      const notices = await count(2)
      const client = notices.find((n) => n.body === 'Client request')
      const server = notices.find((n) => n.body === 'Server request')
      await holdNextClaim(owner)
      a.issues.push(issue('queued'))
      await publish([a, b], [owner])
      await owner.waitForFunction(() => !!window.release)
      await choice.selectOption('off')
      await owner.waitForFunction((i) => window.notices[i].closed, client.i)
      await owner.getByText('1 customized', { exact: true }).waitFor()
      assert.equal(await projectChoice(owner, 'Harbor · ' + a.cwd).inputValue(), 'off')
      await projectChoice(owner, 'Harbor · ' + b.cwd).selectOption('important')
      await editor.getByText('2 customized', { exact: true }).waitFor()
      await owner.keyboard.press('Escape')
      await owner.getByRole('dialog').waitFor({ state: 'hidden' })
      await click(client)
      assert.equal(await owner.getByRole('dialog').count(), 0)
      await publish([a, b], [editor])
      await choice.selectOption('default')
      assert.equal(await projectChoice(editor, 'Harbor · ' + b.cwd).inputValue(), 'important')
      await owner.evaluate(() => window.release())
      await owner.waitForFunction(() => window.settled)
      await publish([b, a])
      await count(2)
      await click(server)
      await owner.getByRole('dialog').getByText('Server request', { exact: true }).waitFor()
      assert.equal(await owner.evaluate(() => localStorage.getItem('relay:project')), b.id)
      a.issues.push(issue('new'))
      await publish([a, b])
      assert.equal((await count(3)).find((n) => !n.closed).body, 'Private /work/new')
    },
  )

  await t.test('a delayed project mute applies only to its pending claim even after reset', async (t) => {
    const { tab, publish, count } = await fixture(t, { enabled: true })
    const page = await tab()
    const [a, b] = ['docs', 'docs-v2'].map(project)
    await publish([a, b])
    b.issues.push(issue('same'))
    await publish([a, b])
    await count(1)
    await holdNextClaim(page)
    a.issues.push(issue('same'))
    await publish([a, b])
    await page.waitForFunction(() => !!window.release)
    await page.evaluate(() => {
      const key = 'relay:alerts:project:docs'
      for (const newValue of ['off', null])
        window.dispatchEvent(new StorageEvent('storage', { key, newValue }))
      window.release()
    })
    await page.waitForFunction(() => window.settled)
    assert.ok(!(await count(1))[0].closed)
  })

  for (const restriction of ['project mute', 'permission revocation'])
    await t.test(
      'pending claims and saved clicks recheck a ' + restriction + ' before any change event',
      async (t) => {
        const { tab, publish, count, click } = await fixture(t, { enabled: true })
        const page = await tab()
        const p = project('delayed')
        await publish([p])
        p.issues.push(issue('visible'))
        await publish([p])
        const [old] = await count(1)
        await holdNextClaim(page)
        p.issues.push(issue('queued'))
        await publish([p])
        await page.waitForFunction(() => !!window.release)
        await page.evaluate((restriction) => {
          if (restriction === 'project mute') localStorage.setItem('relay:alerts:project:delayed', 'off')
          else Notification.permission = 'denied'
          window.release()
        }, restriction)
        await page.waitForFunction(() => window.settled)
        await click(old)
        assert.ok((await count(1))[0].closed)
        assert.equal(await page.getByRole('dialog').count(), 0)
      },
    )

  await t.test('a failed project write mutes only that project in this tab until retry', async (t) => {
    const { tab, publish, count } = await fixture(t, { enabled: true })
    const page = await tab()
    const [a, b] = ['limited', 'unaffected'].map(project)
    await publish([a, b])
    await projectSettings(page)
    await page.evaluate(() => {
      const write = Storage.prototype.setItem
      Storage.prototype.setItem = function (key, value) {
        if (key === 'relay:alerts:project:limited') {
          Storage.prototype.setItem = write
          throw new Error('Quota exceeded')
        }
        return write.call(this, key, value)
      }
    })
    const choice = projectChoice(page, a.name)
    await choice.selectOption('off')
    await page.getByRole('alert').filter({ hasText: 'muted in this tab' }).waitFor()
    a.issues.push(issue('held'))
    b.issues.push(issue('ok'))
    await publish([a, b])
    assert.equal((await count(1))[0].body, 'Private /work/ok')
    await choice.selectOption('off')
    assert.equal(await choice.inputValue(), 'off')
    await choice.selectOption('default')
    a.issues.push(issue('fresh'))
    await publish([a, b])
    assert.equal((await count(2))[1].body, 'Private /work/fresh')
  })

  await t.test('two tabs, colliding IDs, exact clicks, stale closures and silent startup', async (t) => {
    const { tab, pages, publish, count, click } = await fixture(t, { enabled: true })
    await tab()
    await tab()
    const a = project('alpha'),
      b = project('beta'),
      demo = { ...project('demo'), demo: true }
    a.issues = [issue('already-open')]
    const projects = [demo, a, b]
    await publish(projects)
    await count(0)
    demo.issues = [issue('old-demo')]
    a.issues.push(issue('shared'))
    b.issues = [{ ...issue('shared'), title: 'Beta question' }]
    await publish(projects)
    await publish(projects)
    const notices = await count(2)
    assert.equal(new Set(notices.map((n) => n.tag)).size, 2)
    const beta = notices.find((n) => n.body === 'Beta question')
    const alpha = notices.find((n) => n.body === 'Private /work/shared')
    assert.equal(alpha.title, 'Secret alpha needs your input')
    await click(beta)
    const target = pages[beta.tab]
    await target.getByRole('dialog').getByText('Beta question', { exact: true }).waitFor()
    assert.equal(await target.evaluate(() => localStorage.getItem('relay:project')), b.id)
    await target.keyboard.press('Escape')
    a.issues.pop()
    await publish(projects)
    await click(alpha)
    assert.equal(await pages[alpha.tab].getByRole('dialog').count(), 0)
    assert.ok((await count(2)).every((n) => n.closed))
    a.issues.push(issue('shared'))
    await publish(projects)
    const reopened = (await count(3)).find((notice) => !notice.closed)
    assert.equal(reopened.tag, alpha.tag)
    await publish([demo, b])
    await click(reopened)
    assert.equal(await pages[reopened.tab].getByRole('dialog').count(), 0)
    await count(3)
  })

  await t.test(
    'quiet and private preferences sync without changing the Inbox or replaying old work',
    async (t) => {
      const { tab, publish, count } = await fixture(t)
      const a = await tab(),
        b = await tab()
      const p = project('private-project')
      await publish([p])
      p.issues.push(issue('before-opt-in'))
      await publish([p])
      await settings(a)
      await settings(b)
      await toggle(a, 'Only blockers and decisions').check()
      await toggle(a, 'Hide details').check()
      await toggle(a).check()
      await b.waitForFunction(
        () =>
          document.querySelector('[aria-label="Hide details"]').checked &&
          document.querySelector('[aria-label^="Notify me"]').checked,
      )
      assert.ok(await toggle(b).isChecked())
      assert.equal(await a.evaluate(() => window.prompts), 0)
      const task = (id, deps = []) => ({
        id,
        title: id,
        status: 'blocked',
        worker: 'owner',
        deps,
        at: 1,
        context: '',
        expected: '',
      })
      p.tasks = [task('independent'), task('upstream'), task('downstream', ['upstream'])]
      p.issues.push(
        { ...issue('routine', 'review'), task: 'independent' },
        { ...issue('needs-review', 'review'), task: 'upstream' },
        issue('approval', 'permission'),
        { ...issue('proposal', 'review'), proposalId: 'plan' },
        { ...issue('changed', 'review'), reviewChanges: [{ id: 'd' }] },
        issue('error', 'failed'),
        issue('exchange', 'exchange'),
      )
      await publish([p])
      const sent = await count(6)
      for (const { title, body, tag } of sent) {
        assert.equal(title, 'Relay')
        assert.equal(body, 'Open your Inbox to review a new request.')
        assert.doesNotMatch(tag, /private-project|Private|owner|proposal|approval|changed|exchange|error/)
      }
      assert.match(await b.title(), /^\(8\)/)
      await toggle(b, 'Only blockers and decisions').uncheck()
      await publish([p])
      await count(6)
      p.issues.push(issue('new-result', 'review'))
      await publish([p])
      await count(7)
      await toggle(a).uncheck()
      p.issues.push(issue('muted'))
      await publish([p])
      assert.ok((await count(7)).every((n) => n.closed))
      assert.match(await b.title(), /^\(10\)/)
    },
  )

  await t.test('privacy retires visible details and a queued delivery rechecks live scope', async (t) => {
    const { tab, publish, count, click } = await fixture(t, { enabled: true })
    const page = await tab()
    const p = project('sensitive')
    await publish([p])
    p.issues.push(issue('shown'))
    await publish([p])
    const [shown] = await count(1)
    await settings(page)
    await toggle(page, 'Hide details').check()
    assert.ok((await count(1))[0].closed)
    await click(shown)
    assert.ok(await toggle(page).isVisible())

    // Stall the claim so the issue disappears between scheduling and display.
    await holdNextClaim(page)
    p.issues.push(issue('expired'))
    await publish([p])
    await page.waitForFunction(() => !!window.release)
    p.issues.pop()
    await publish([p])
    await page.evaluate(() => window.release())
    p.issues.push(issue('budget:task:build', 'budget'))
    await publish([p])
    const fresh = (await count(2))[1]
    await click(fresh)
    await page.getByRole('heading', { name: 'Usage & limits' }).waitFor()
    await count(2)
  })

  await t.test('a late permission grant cannot undo another tab’s opt-out', async (t) => {
    const { tab, publish, count } = await fixture(t, { permission: 'default' })
    const a = await tab(),
      b = await tab()
    const p = project('permission')
    await publish([p])
    await settings(a)
    await a.evaluate(() => {
      Notification.requestPermission = () =>
        new Promise((resolve) => {
          window.grant = () => resolve((Notification.permission = 'granted'))
        })
    })
    await toggle(a).click()
    await a.waitForFunction(() => !!window.grant)
    await b.evaluate(() => localStorage.setItem('relay:alerts', 'on'))
    await a.waitForFunction(() => document.querySelector('[aria-label^="Notify me"]').checked)
    await b.evaluate(() => localStorage.setItem('relay:alerts', 'off'))
    await a.waitForFunction(() => !document.querySelector('[aria-label^="Notify me"]').checked)
    await a.evaluate(() => window.grant())
    p.issues.push(issue('later'))
    await publish([p])
    await count(0)
    assert.equal(await a.evaluate(() => localStorage.getItem('relay:alerts')), 'off')
  })

  await t.test('a failed privacy write mutes this tab and closes detailed notices', async (t) => {
    const { tab, publish, count } = await fixture(t, { enabled: true })
    const page = await tab()
    const p = project('private')
    await publish([p])
    p.issues.push(issue('shown'))
    await publish([p])
    await count(1)
    await settings(page)
    await page.evaluate(() => {
      const save = Storage.prototype.setItem
      Storage.prototype.setItem = function (key, value) {
        if (key === 'relay:alerts:hidden') throw new Error('storage full')
        return save.call(this, key, value)
      }
    })
    await toggle(page, 'Hide details').press('Space')
    await page.getByText(/This tab is muted/).waitFor()
    assert.ok((await count(1))[0].closed)
    p.issues.push(issue('private-title'))
    await publish([p])
    await count(1)
    assert.match(await page.title(), /^\(2\)/)
  })

  for (const failure of ['missing', 'refused'])
    await t.test('tabs share opaque claims when Web Locks are ' + failure, async (t) => {
      const { tab, publish, count } = await fixture(t, { enabled: true })
      const p = project('sensitive')
      for (const page of [await tab(), await tab()])
        await page.evaluate((mode) => {
          if (mode === 'missing') Object.defineProperty(navigator, 'locks', { value: undefined })
          else
            navigator.locks.request = async () => {
              throw new DOMException('Locks disabled', 'SecurityError')
            }
        }, failure)
      await publish([p])
      p.issues.push(issue('secret'))
      await publish([p])
      await count(1)
      await publish([p])
      await count(1)
    })

  await t.test(
    'a quiet review alerts once if it becomes a blocker or a pinned decision changes',
    async (t) => {
      const { tab, publish, count } = await fixture(t, { enabled: true })
      const a = await tab()
      const p = project('reviews')
      await a.evaluate(() => localStorage.setItem('relay:alerts:important', 'on'))
      await publish([p])
      p.workers.push({ ...p.workers[0], id: 'api', name: 'Jan' })
      const task = (id, worker = 'owner') => ({ id, title: id, status: 'blocked', worker, deps: [], at: 1 })
      p.tasks = [task('ui'), task('api', 'api')]
      p.issues = p.tasks.map(({ id, worker }) => ({ ...issue(id, 'review'), worker, task: id }))
      await publish([p])
      await a.evaluate(() => window.dispatchEvent(new Event('focus')))
      p.tasks.push({ ...task('test'), status: 'waiting', codeDeps: ['ui'] })
      p.issues[1].reviewChanges = [{ id: 'policy', revision: 1 }]
      await publish([p])
      const alerts = await count(2)
      assert.deepEqual(alerts.map((n) => n.body).sort(), p.issues.map((i) => i.title).sort())
      p.tasks[2].status = 'completed'
      p.issues[1].reviewChanges = []
      await publish([p])
      assert.ok((await count(2)).every((n) => n.closed))
      p.tasks[2].status = 'waiting'
      p.issues[1].reviewChanges = [{ id: 'policy', revision: 2 }]
      p.issues.push(issue('permission', 'permission'))
      await publish([p])
      await publish([p])
      assert.equal((await count(3))[2].body, 'Private /work/permission')
    },
  )

  await t.test(
    'a sibling that resolves a hold retires a disconnected owner before the same ID reopens',
    async (t) => {
      const { tab, publish, count, click } = await fixture(t, { enabled: true })
      const a = await tab(),
        b = await tab()
      const p = project('held')
      await publish([p], [a, b], 'boot:1')
      p.issues = [issue('budget:task:report', 'budget')]
      await publish([p], [a], 'boot:2')
      const [banner] = await count(1)
      await publish([p], [b], 'boot:2')
      await a.evaluate(() => window.disconnect())
      p.issues = []
      await publish([p], [b], 'boot:3')
      await a.waitForFunction(() => window.notices[0].closed)
      await click(banner)
      assert.equal(await a.getByRole('dialog').count(), 0)
      p.issues = [issue('budget:task:report', 'budget')]
      await publish([p], [b], 'boot:4')
      const fresh = (await count(2)).find((n) => !n.closed)
      assert.equal(fresh.tab, 1)
      await publish([p], [a], 'boot:4')
      await publish([{ ...p, issues: [] }], [a, b], 'boot:3')
      await publish([p], [a, b], 'boot:5')
      await count(2)
    },
  )

  await t.test('a lagging tab receives a dismissal before its old open snapshot', async (t) => {
    const { tab, publish, count } = await fixture(t, { enabled: true })
    const a = await tab(),
      b = await tab()
    const p = project('delivery')
    await publish([p], [a, b], 'live:1')
    p.issues = [issue('failed-delivery', 'delivery')]
    await publish([p], [a], 'live:2')
    await count(1)
    const resolved = { ...p, issues: [{ ...p.issues[0], closed: 'Dismiss' }] }
    await publish([resolved], [a], 'live:3')
    assert.ok((await count(1))[0].closed)
    // This frame is newer than B's own cursor. A has already seen the dismissal.
    await publish([p], [b], 'live:2')
    await publish([resolved], [b], 'live:3')
    await count(1)
  })

  await t.test('a background tab retires detailed alerts when a privacy update is delayed', async (t) => {
    const { tab, publish, count, click } = await fixture(t, { enabled: true })
    const a = await tab()
    const p = project('hidden')
    await publish([p])
    p.issues.push(issue('before'))
    await publish([p])
    const [banner] = await count(1)
    // Simulate a suspended tab which missed its storage event.
    await a.evaluate(() => {
      localStorage.setItem('relay:alerts:hidden', 'on')
      Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true })
      document.dispatchEvent(new Event('visibilitychange'))
    })
    assert.ok((await count(1))[0].closed)
    await click(banner)
    assert.equal(await a.getByRole('dialog').count(), 0)
    p.issues.push(issue('later', 'permission'))
    await publish([p])
    const privateNotice = (await count(2))[1]
    assert.equal(privateNotice.title, 'Relay')
    assert.doesNotMatch(JSON.stringify(privateNotice), /Secret|Private|hidden|work|later|owner/)
  })

  await t.test(
    'a delayed privacy restriction protects a pending banner even after the setting changes again',
    async (t) => {
      const { tab, publish, count } = await fixture(t, { enabled: true })
      const page = await tab()
      const p = project('locked')
      await publish([p])
      await holdNextClaim(page)
      p.issues.push(issue('hidden-request'))
      await publish([p])
      await page.waitForFunction(() => !!window.release)
      await page.evaluate(() => {
        // Both events from another tab can arrive together after a suspension.
        const key = 'relay:alerts:hidden'
        localStorage.setItem(key, 'off')
        for (const newValue of ['on', 'off'])
          window.dispatchEvent(new StorageEvent('storage', { key, newValue }))
        window.release()
      })
      const [hidden] = await count(1)
      assert.equal(hidden.title, 'Relay')
      assert.equal(hidden.body, 'Open your Inbox to review a new request.')
      p.issues.push(issue('public-again'))
      await publish([p])
      assert.equal((await count(2))[1].body, 'Private /work/public-again')
    },
  )

  await t.test('a delayed tab does not show an already issued notification after owner reload', async (t) => {
    const { tab, publish, count } = await fixture(t, { enabled: true })
    const a = await tab(),
      b = await tab()
    const p = project('reload')
    await publish([p])
    await holdNextClaim(b)
    p.issues = [issue('duplicate')]
    await publish([p], [b])
    await b.waitForFunction(() => !!window.release)
    await publish([p], [a])
    assert.equal((await count(1))[0].tab, 0)
    await a.reload()
    await a.waitForFunction(() => !!window.publish)
    await publish([p], [a])
    await b.evaluate(() => {
      // A background claim may outlive the one-minute deduplication window.
      const now = performance.now.bind(performance)
      performance.now = () => now() + 70_000
      window.release()
    })
    await b.waitForFunction(() => window.settled)
    await count(0)
  })

  await t.test(
    'a burst follows Inbox priority and each grouped question opens its own recommendation',
    async (t) => {
      const { tab, publish, count, click } = await fixture(t, { enabled: true })
      const page = await tab()
      const a = project('clients'),
        b = project('ops')
      await publish([a, b])
      const title = 'Keep existing links?'
      a.workers.push({ ...a.workers[0], id: 'reviewer', name: 'Jan' })
      a.tasks = a.workers.map(({ id }) => ({
        id,
        title: 'Check ' + id,
        worker: id,
        status: 'blocked',
        deps: [],
        at: 1,
      }))
      const dependent = {
        id: 'audit',
        title: 'Audit links',
        worker: 'owner',
        status: 'waiting',
        deps: ['reviewer'],
        at: 2,
        dueAt: Date.now() + 60_000,
      }
      a.tasks.push(dependent)
      a.issues = a.workers.map(({ id }, i) => ({
        ...issue(id),
        title,
        task: id,
        worker: id,
        recommendation: i ? 'Retire them' : 'Keep them',
      }))
      b.issues = [issue('owner', 'permission')]
      const projects = [a, b]
      const group = decisionGroups(projects).find((g) => g.issues.length === 2)
      assert.ok(answerScope(group))
      assert.equal(workGate(a, dependent).issue.id, 'reviewer')
      assert.equal(attentionSignals(projects, dependent.dueAt - 60_000).urgent[0].label, 'Due soon')
      assert.equal(attentionSignals(projects, dependent.dueAt).urgent[0].label, 'Overdue')
      assert.deepEqual(
        rankedDecisions(projects).map(({ issue }) => issue.kind),
        ['permission', 'question', 'question'],
      )
      // The OS controls display order. Check the sequence submitted by Relay.
      await page.evaluate(() => {
        const request = navigator.locks.request.bind(navigator.locks)
        window.claims = []
        navigator.locks.request = (tag, ...args) => {
          window.claims.push(tag)
          return request(tag, ...args)
        }
      })
      await publish(projects)
      const banners = await count(3)
      const claims = await page.evaluate(() => window.claims)
      assert.equal(claims[0], banners.find((n) => n.body === 'Private /work/owner').tag)
      for (const [i, advice] of ['Retire them', 'Keep them'].entries()) {
        const banner = banners.find((n) => n.tag === claims[i + 1])
        assert.equal(banner.body, title)
        await click(banner)
        await page.getByRole('dialog').getByText(advice, { exact: true }).waitFor()
        assert.equal(await page.evaluate(() => localStorage.getItem('relay:project')), a.id)
        await page.keyboard.press('Escape')
      }
      a.issues.forEach((i) => (i.closed = 'Responded'))
      b.issues[0].closed = 'Declined'
      b.issues.push({ ...issue('delivery', 'delivery'), closed: 'Dismiss' })
      await publish(projects)
      await page.evaluate(() => window.disconnect())
      await publish(projects)
      assert.ok((await count(3)).every((n) => n.closed))
    },
  )

  for (const permission of ['default', 'denied', 'unsupported'])
    await t.test('phone settings with permission ' + permission, async (t) => {
      const { tab, publish, count } = await fixture(t, { permission, width: 360 })
      const page = await tab()
      const p = project('phone')
      await publish([p])
      await settings(page)
      if (permission === 'unsupported') {
        await page.getByText(/notifications are unavailable/).waitFor()
        assert.equal(await toggle(page).count(), 0)
      } else {
        if (permission === 'default') await toggle(page).click()
        await page.getByText(/Notifications are blocked/).waitFor()
        assert.equal(await toggle(page).isChecked(), false)
      }
      assert.ok(await page.locator('.pref-content').evaluate((el) => el.scrollWidth <= el.clientWidth + 1))
      assert.equal(await page.evaluate(() => window.prompts), permission === 'default' ? 1 : 0)
      p.issues.push(issue('approval', 'permission'))
      await publish([p])
      await count(0)
      assert.match(await page.title(), /^\(1\)/)
    })
})
