// Real review decisions and receipts, with a disposable repository and a
// scripted loopback provider. Clipboard writes stay inside the test page.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'
import { chromium } from 'playwright'
import { button, loopbackHost, poll } from './helpers/loopback-host.mjs'

const dialog = (win) => win.getByRole('dialog')
const field = (win) => dialog(win).getByRole('textbox', { name: 'Request changes' })
async function edit(win, text) {
  await field(win).fill(text)
  await dialog(win)
    .getByText(/Feedback saved on this device/)
    .waitFor()
}
async function saved(win) {
  return win.evaluate(async () => {
    const request = indexedDB.open('relay-review-feedback')
    return new Promise((resolve, reject) => {
      request.onerror = () => reject(request.error)
      request.onsuccess = () => {
        const db = request.result
        const rows = db.transaction('feedback').objectStore('feedback').getAll()
        rows.onerror = () => reject(rows.error)
        rows.onsuccess = () => resolve(rows.result.map((row) => row.text))
        db.close()
      }
    })
  })
}

for (const scenario of [
  'another window approves',
  'pending send rejected',
  'send acknowledged',
  'save failed before approval',
  'dismissal needs retry',
]) {
  test(
    'resolved review keeps only unsubmitted local feedback when ' + scenario,
    { timeout: 60000 },
    async (t) => {
      const pending = scenario === 'pending send rejected'
      const sent = scenario === 'send acknowledged'
      const failed = scenario === 'save failed before approval'
      const note = 'Check the empty order.\nKeep the rounding rule.'
      const request = 'Cover multiple items in a single transaction.'
      const { relay, current, page, click, errors, actions, requests } = await loopbackHost(
        t,
        'review-feedback',
        (_, n) => {
          if (n === 1) {
            commit('price * count')
            return 'Checkout now includes item counts.'
          }
          return 'Reviewed checkout. Check the rounding rule.'
        },
      )
      const { cwd } = await current()
      function commit(expression) {
        const git = (...args) =>
          execFileSync(
            'git',
            ['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', ...args],
            { cwd, env: relay.env },
          )
        writeFileSync(
          join(cwd, 'checkout.mjs'),
          'export const total = (price, count) => ' + expression + '\n',
        )
        git('add', 'checkout.mjs')
        git('commit', '-qm', 'Calculate total using ' + expression)
      }
      commit('price')
      await page
        .getByRole('textbox', { name: 'First assignment' })
        .fill('Include item count in checkout totals.')
      await page.getByRole('combobox', { name: 'Assignment mode' }).selectOption('pair')
      await button(page, 'Start pair').click()
      await click('Close')
      const review = await poll(
        async () => (await current()).issues.find((i) => i.kind === 'review' && !i.closed),
        'review',
      )
      const url = new URL(page.url()).origin
      await page.context().browser().close()
      let context
      async function launch() {
        context = await chromium.launchPersistentContext(join(relay.home, 'profile'), {
          viewport: { width: 1152, height: 720 },
        })
        context.setDefaultTimeout(6500)
        context.on('weberror', (e) => errors.push(e.error().message))
        context.on('request', (req) => {
          if (req.url() === url + '/api/action') actions.push(req.postDataJSON())
        })
        await context.route('**/*', (route) =>
          new URL(route.request().url()).origin === url ? route.continue() : route.abort(),
        )
        await context.addInitScript(() =>
          Object.defineProperty(navigator, 'clipboard', {
            value: {
              writeText: async (text) => {
                window.copied = text
              },
            },
          }),
        )
        const win = context.pages()[0] ?? (await context.newPage())
        await win.goto(url)
        return win
      }
      async function open(win, resolved = false) {
        await win
          .locator('nav')
          .getByRole('button', { name: /^(Repository inbox|Inbox)/ })
          .click()
        if (resolved) await button(win, 'Resolved').click()
        await win.locator('.decision-row').filter({ hasText: review.title }).click()
        if (!resolved) await field(win).waitFor()
      }
      const release = Promise.withResolvers()
      try {
        const writer = await launch()
        await open(writer)
        const other = await context.newPage()
        await other.goto(url)
        await open(other)
        if (failed) {
          await edit(writer, 'Earlier saved feedback')
          await writer.evaluate(() => {
            const put = IDBObjectStore.prototype.put
            IDBObjectStore.prototype.put = function (...args) {
              if (this.transaction.db.name === 'relay-review-feedback')
                throw new DOMException('Full', 'QuotaExceededError')
              return put.apply(this, args)
            }
            window.restoreFeedbackStorage = () => {
              IDBObjectStore.prototype.put = put
            }
          })
          await field(writer).fill(note)
          await dialog(writer)
            .getByText(/Could not save feedback on this device/)
            .waitFor()
        } else await edit(writer, note)
        if (pending) {
          await writer.route('**/api/action', async (route) => {
            if (route.request().postDataJSON().type === 'resolve') await release.promise
            return route.continue()
          })
          await button(dialog(writer), 'Send back').click()
          await button(dialog(writer), 'Close').click()
          await open(writer)
          await dialog(writer)
            .getByText(/Waiting for confirmation/)
            .waitFor()
          assert.equal(await field(writer).inputValue(), note)
          assert.ok(!(await field(writer).isEditable()))
        }
        if (sent) await edit(other, request)
        await button(dialog(other), sent ? 'Send back' : 'Accept result').click()
        await field(writer).waitFor({ state: 'hidden' })
        if (pending) {
          assert.equal(await button(dialog(writer), 'View feedback').count(), 0)
          assert.deepEqual(await saved(writer), [note])
          const rejected = writer.waitForResponse(
            (res) => res.url() === url + '/api/action' && res.request().postDataJSON().type === 'resolve',
          )
          release.resolve()
          assert.equal((await rejected).status(), 400)
        }
        const view = button(dialog(writer), 'View feedback')
        await view.waitFor()
        if (failed) {
          const quitAllowed = () =>
            writer.evaluate(() => window.dispatchEvent(new Event('relay:can-quit', { cancelable: true })))
          assert.equal(await quitAllowed(), false)
          assert.deepEqual(await saved(writer), ['Earlier saved feedback'])
          const retry = button(dialog(writer), 'Retry save')
          assert.ok(await retry.isVisible(), 'The resolved review must provide a retry for unsaved feedback.')
          await writer.evaluate(() => window.restoreFeedbackStorage())
          await retry.click()
          await poll(quitAllowed, 'durable feedback before quit')
          assert.deepEqual(await saved(writer), [note])
        }
        assert.ok(!(await dialog(writer).innerText()).includes(note.split('\n')[0]))
        await view.click()
        assert.equal(
          await dialog(writer).getByRole('region', { name: 'Local feedback' }).locator('p').textContent(),
          note,
        )
        await poll(async () => (await saved(writer)).length === 1, 'only unsent feedback retained')
        assert.deepEqual(await saved(writer), [note])
        if (scenario === 'dismissal needs retry') {
          await writer.evaluate(() => {
            const remove = IDBObjectStore.prototype.delete
            IDBObjectStore.prototype.delete = function (...args) {
              if (this.transaction.db.name === 'relay-review-feedback') throw Error('Removal failed')
              return remove.apply(this, args)
            }
            window.restoreRemoval = () => {
              IDBObjectStore.prototype.delete = remove
            }
          })
          await button(dialog(writer), 'Dismiss feedback').click()
          const retry = button(dialog(writer), 'Retry removal')
          await retry.waitFor()
          assert.deepEqual(await saved(writer), [note])
          const quitAllowed = () =>
            writer.evaluate(() => window.dispatchEvent(new Event('relay:can-quit', { cancelable: true })))
          assert.equal(await quitAllowed(), false)
          await writer.evaluate(() => window.restoreRemoval())
          await retry.click()
          await poll(quitAllowed, 'feedback removed before quit')
          assert.deepEqual(await saved(writer), [])
          assert.equal(actions.filter((a) => a.type === 'resolve').length, 1)
          assert.equal(requests.length, 2)
          assert.deepEqual(errors, [])
          return
        }
        if (sent) {
          const next = await poll(
            async () =>
              (await current()).issues.find((i) => i.kind === 'review' && !i.closed && i.id !== review.id),
            'next attempt',
          )
          assert.equal(next.result, review.result)
          assert.ok(JSON.stringify(requests).includes(request))
        }
        await context.close()
        await relay.stop()
        assert.equal(await relay.start(), url)
        const reopened = await launch()
        if (sent) {
          await open(reopened)
          assert.equal(await field(reopened).inputValue(), '')
          assert.equal(await button(dialog(reopened), 'Restore feedback').count(), 0)
          assert.equal(await button(dialog(reopened), 'View feedback').count(), 0)
          await button(dialog(reopened), 'Close').click()
        }
        if (failed) {
          await reopened.evaluate(() => {
            const scan = IDBObjectStore.prototype.openCursor
            IDBObjectStore.prototype.openCursor = function (...args) {
              if (this.transaction.db.name === 'relay-review-feedback') throw Error('Read failed')
              return scan.apply(this, args)
            }
            window.restoreRead = () => {
              IDBObjectStore.prototype.openCursor = scan
            }
          })
        }
        await open(reopened, true)
        const receipt = dialog(reopened)
        if (failed) {
          const retry = button(receipt, 'Retry lookup')
          await retry.waitFor()
          assert.equal(await button(receipt, 'View feedback').count(), 0)
          await reopened.evaluate(() => window.restoreRead())
          await retry.click()
        }
        await button(receipt, 'View feedback').press('Enter')
        await button(receipt, 'Copy feedback').press('Enter')
        await receipt.getByText('Feedback copied.').waitFor()
        assert.equal(await reopened.evaluate(() => window.copied), note)
        assert.equal(await button(receipt, 'Send back').count(), 0)
        assert.equal(await field(reopened).count(), 0)
        await button(receipt, 'Dismiss feedback').press('Enter')
        await receipt.getByRole('region', { name: 'Local feedback' }).waitFor({ state: 'hidden' })
        assert.deepEqual(await saved(reopened), [])
        assert.equal(actions.filter((a) => a.type === 'resolve').length, pending ? 2 : 1)
        assert.equal(requests.length, sent ? 3 : 2)
        assert.ok(!JSON.stringify(requests).includes(note.split('\n')[0]))
        assert.deepEqual(errors, [])
      } finally {
        release.resolve()
        await context?.close()
      }
    },
  )
}
