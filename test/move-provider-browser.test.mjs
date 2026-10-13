import assert from 'node:assert/strict'
import test from 'node:test'
import { detailsPage } from './helpers/details-page.mjs'

const source = { id: 'a', accountId: 'work', name: 'Source', chat: [], missionVersion: 'a'.repeat(64) }
const backup = { ...source, id: 'b', name: 'Backup', missionVersion: 'b'.repeat(64) }
const offline = { ...source, id: 'c', accountId: 'away', name: 'Editor', missionVersion: 'c'.repeat(64) }
const task = {
  id: 'docs',
  worker: source.id,
  title: 'Check links',
  deps: [],
  status: 'interrupted',
  assignmentVersion: 'v1',
  at: 1,
}
const project = {
  id: 'p',
  name: 'Docs',
  cwd: '/docs',
  branch: 'main',
  tasks: [task],
  issues: [
    { id: 'lost', worker: source.id, task: task.id, kind: 'interrupted', title: 'Disconnected', at: 2 },
  ],
  notes: [],
  events: [],
  messages: [],
}
const personal = { id: 'default', name: 'Personal', provider: 'codex', online: true, signedIn: true }

for (const editing of [false, true]) {
  test(
    (editing ? 'Edit' : 'Reassign') +
      ' drops a mismatched destination but keeps the original source identifiable',
    async (t) => {
      const ui = await detailsPage(t)
      if (!ui) return
      const { page, errors } = ui
      const show = async (recycled, removed = false) => {
        const workers = [source, backup, offline].map((worker) =>
          recycled && worker.accountId === 'work' ? { ...worker, threadAccountMismatch: true } : worker,
        )
        const accounts = [
          personal,
          {
            ...personal,
            id: 'work',
            provider: recycled ? 'claude' : 'codex',
            name: recycled ? 'Replacement' : 'Studio',
          },
          { ...personal, id: 'away', name: 'Travel', online: false, signedIn: false },
        ]
        if (removed) accounts.pop()
        const p = { ...project, workers }
        await page.evaluate(
          (args) => window.show(args),
          [p, { kind: 'task', id: task.id }, { ...personal, accounts, projects: [p] }],
        )
      }
      const button = (name) => page.getByRole('button', { name, exact: true })
      const select = page.getByRole('combobox', { name: editing ? /^Assign to/ : 'Reassign to' })
      const submit = button(editing ? 'Save changes' : 'Reassign task')
      await show(false)
      await button(editing ? 'Edit' : 'Reassign').press('Enter')
      await select.selectOption(backup.id)
      assert.ok(await submit.isEnabled())
      // The destination's missionVersion did not change. Invalidate the
      // selection anyway and never restore it automatically on reconnect.
      await show(true)
      assert.equal(await select.locator('option[value="b"]').count(), 0)
      assert.equal(await select.inputValue(), '')
      assert.ok(await submit.isDisabled())
      await show(false)
      assert.ok(await submit.isDisabled())
      await show(true)
      await show(true, true)
      assert.equal(await select.locator('option[value="c"]').count(), 0)
      assert.ok(await submit.isDisabled())
      await show(true)
      await select.selectOption(offline.id)
      const review = page.getByRole('region', { name: 'Reassignment review' })
      const [from, to] = await review.locator('dd').allInnerTexts()
      assert.match(from, /Source.*work.*Thread account mismatch/)
      assert.doesNotMatch(from, /Replacement|Personal|Studio|Offline/)
      assert.match(to, /Editor.*Travel.*Offline/)
      assert.ok(await submit.isEnabled())
      await submit.press('Enter')
      const events = await page.evaluate(() => window.events)
      assert.equal(events.length, 1)
      assert.equal(events[0].type, editing ? 'editTask' : 'reassign')
      assert.equal(events[0].data.worker, offline.id)
      assert.equal(events[0].data.expectedOwner, offline.missionVersion)
      assert.deepEqual(errors, [])
    },
  )
}
