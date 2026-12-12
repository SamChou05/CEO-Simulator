import assert from 'node:assert/strict'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { chromium } from 'playwright'
import { assignmentVersion } from '../server/assignment-version.mjs'
import { moveQueued } from '../server/queue-order.mjs'
import { makeProject } from '../server/store.mjs'

test('Thread Tasks prioritizes only this agent’s ready assignments', async (t) => {
  let browser
  try {
    browser = await chromium.launch()
  } catch (error) {
    if (!error.message.includes("Executable doesn't exist")) throw error
    return t.skip('Install Playwright Chromium for the queue controls test')
  }
  t.after(() => browser.close())
  const { outputFiles } = await build({
    stdin: {
      loader: 'tsx',
      resolveDir: fileURLToPath(new URL('..', import.meta.url)),
      contents: `
        import { createRoot } from 'react-dom/client'
        import { flushSync } from 'react-dom'
        import './src/style.css'
        import { Details } from './src/Details'
        import './src/workspace.css'
        import './src/themes.css'
        const root = createRoot(document.querySelector('.modal'))
        const act = async (type, data) => {
          const snapshot = await window.apply(type,data)
          if (!snapshot) throw new Error('Stale request')
          window.publish(snapshot)
        }
        window.publish = p => flushSync(()=>root.render(
          <Details p={p} act={act} panel={{kind:'thread', id:'a', tab:'tasks'}}
            foreground open={panel=>window.opened=panel} />
        ))
        window.addEventListener('keydown', e => {
          if (e.key === 'Escape' && !e.defaultPrevented) root.unmount()
        })
      `,
    },
    jsx: 'automatic',
    bundle: true,
    write: false,
    outdir: 'memory',
  })
  const output = (ext) => outputFiles.find((file) => file.path.endsWith(ext)).text
  for (const width of [1280, 390, 320])
    await t.test(width + 'px', async (t) => {
      const phone = width < 500
      const page = await browser.newPage({
        offline: true,
        viewport: { width, height: width === 320 ? 640 : 860 },
        hasTouch: phone,
      })
      t.after(() => page.close())
      page.setDefaultTimeout(4000)
      const errors = []
      page.on('pageerror', (error) => errors.push(error.message))
      const p = makeProject('Garden', '/fixture/garden', 'main')
      const worker = {
        id: 'a',
        name: 'Ari',
        role: 'Engineer',
        skin: 1,
        chat: [],
        run: { task: 'live', turn: 'turn' },
      }
      p.workers.push(worker)
      const task = (id, title, status = 'queued', worker = 'a') => ({
        id,
        title,
        status,
        worker,
        at: 1,
        deps: [],
      })
      p.tasks.push(
        task('live', 'Design API', 'working'),
        task('test', 'Test API'),
        task('peer', 'Other thread', 'queued', 'b'),
        task('wait', 'Publish release', 'waiting'),
        task('docs', 'Write docs'),
        task('review', 'Check release notes'),
        task('changelog', 'Update changelog and document every new option'),
      )
      const calls = []
      let hold
      const refused = []
      const snapshot = () => ({
        ...p,
        tasks: p.tasks.map((t) => ({ ...t, assignmentVersion: assignmentVersion(t) })),
      })
      const queue = () => p.tasks.filter((t) => t.status === 'queued' && t.worker === 'a')
      await page.exposeFunction('apply', async (type, data) => {
        calls.push({ type, ...data })
        if (hold) await hold
        const target = p.tasks.find((t) => t.id === data.id)
        if (type === 'moveQueued') {
          try {
            moveQueued(p, { type, ...data })
          } catch (error) {
            refused.push(error.message)
            return
          }
        } else if (type === 'cancel') target.status = 'cancelled'
        return snapshot()
      })
      await page.setContent(
        '<!doctype html><div class="shade drawer panel-thread"><div class="modal"></div></div>',
      )
      await page.addStyleTag({ content: output('.css') })
      await page.addScriptTag({ content: output('.js') })
      const publish = () => page.evaluate((p) => window.publish(p), snapshot())
      const rows = page.locator('.rd-queued-row')
      const row = (name) => rows.filter({ has: page.getByText(name, { exact: true }) })
      const pos = (name) => row(name).getByRole('button', { name: /Queue position/ })
      const picker = page.getByRole('combobox', { name: 'New queue position' })
      const button = (name, where = page) => where.getByRole('button', { name, exact: true })
      const activate = (control) => (phone ? control.tap() : control.press('Enter'))
      const assertFocus = async (loc) => assert.ok(await loc.evaluate((el) => el === document.activeElement))
      const fits = async () =>
        assert.ok(await rows.evaluateAll((list) => list.every((el) => el.clientWidth >= el.scrollWidth)))
      await publish()
      assert.equal(await rows.count(), 4)
      const expectedQueue = queue().map((t) => [t.id, assignmentVersion(t)])
      const first = pos('Test API')
      await activate(first)
      await assertFocus(picker)
      assert.equal(await button('Move').isDisabled(), true)
      await picker.selectOption({ label: '3 · After Check release notes' })
      await fits()
      await activate(button('Move'))
      await page.getByText('Moved from 1 to 3.').waitFor()
      await assertFocus(first)
      assert.deepEqual(calls[0], {
        type: 'moveQueued',
        worker: 'a',
        id: 'test',
        position: 3,
        expectedQueue,
      })
      assert.deepEqual(
        await rows.locator('.rd-queue-title').allTextContents(),
        queue().map((t) => t.title),
      )
      await fits()

      let release
      hold = new Promise((resolve) => {
        release = resolve
      })
      await first.press('ArrowUp')
      await page.locator('.rd-queue-position:disabled').first().waitFor()
      assert.equal(await page.locator('.rd-queue-position:enabled').count(), 0)
      assert.equal(await button('Move to front', row('Test API')).isDisabled(), true)
      release()
      await page.getByText('Moved from 3 to 2.').waitFor()
      await assertFocus(first)
      await page.keyboard.press('ArrowDown')
      await page.getByText('Moved from 2 to 3.').waitFor()
      await assertFocus(first)
      await activate(first)
      await picker.press('Escape')
      await assertFocus(first)
      assert.equal(calls.length, 3)

      // An open position chooser is bound to the full order and assignment versions.
      for (const mutate of [() => (queue()[0].context = 'edited'), () => p.tasks.reverse()]) {
        await activate(first)
        await picker.selectOption('4')
        mutate()
        await publish()
        await picker.waitFor({ state: 'detached' })
        await page.getByText(/Queue changed/).waitFor()
        await assertFocus(first)
      }
      worker.run = { task: 'docs', checking: true }
      await publish()
      await page.getByText(/Checking prerequisites/).waitFor()
      assert.equal(await rows.count(), 4)
      assert.equal(await page.locator('.rd-queue-position:enabled').count(), 0)
      assert.equal(
        await rows
          .getByTitle(/Move to front/)
          .last()
          .isDisabled(),
        true,
      )
      assert.equal(calls.length, 3)
      delete worker.run
      worker.archived = true
      await publish()
      await page.getByText('Restore this agent to reorder.').waitFor()
      assert.equal(await page.locator('.rd-queue-position:enabled').count(), 0)
      delete worker.archived
      await publish()
      // A second edit wins between the latest snapshot and dispatch.
      queue()[0].context = 'A newer change'
      await first.press('ArrowUp')
      await page.waitForFunction(() => document.activeElement.matches('.rd-queue-position:enabled'))
      assert.equal(await page.getByText(/Moved from/).count(), 0)
      assert.match(refused[0], /queue changed/i)
      await publish()
      await row('Test API')
        .getByTitle(/Move to front/)
        .click()
      await rows.first().getByText('Test API').waitFor()
      await page.getByText('Moved from 2 to 1.').waitFor()
      await assertFocus(first)
      await activate(button('Edit', rows.first()))
      assert.deepEqual(await page.evaluate(() => window.opened), { kind: 'task', id: 'test', tab: 'edit' })
      await activate(button('Cancel', rows.first()))
      await fits()
      const prompt = rows.first().getByText('Remove this task?')
      assert.ok(
        await prompt.evaluate((el) => el.clientHeight <= parseFloat(getComputedStyle(el).lineHeight) + 1),
      )
      await activate(button('Confirm cancellation'))
      await row('Test API').waitFor({ state: 'detached' })
      assert.deepEqual(calls.at(-1), {
        type: 'cancel',
        id: 'test',
        worker: 'a',
        queuedOnly: true,
        expectedAssignmentVersion: expectedQueue[0][1],
      })
      assert.deepEqual(errors, [])
    })
})
