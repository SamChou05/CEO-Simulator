// Production Relay and QuickJS. The designer is scripted and the failed
// localStorage write is confined to field drafts in the original tab.
import assert from 'node:assert/strict'
import { join } from 'node:path'
import test from 'node:test'
import { chromium } from 'playwright'
import { relayServer } from './helpers/relay-server.mjs'

const first = 'Confirmed shipment of 23 crates'
const temporary = 'Unconfirmed shipment of 19 crates'
const followUp = 'Call the carrier after 10'
const button = (root, name) => root.getByRole('button', { name, exact: typeof name === 'string' })
const field = (root, name) => root.getByRole('textbox', { name, exact: true })
const history = (page) => page.getByRole('dialog', { name: 'Field drafts', exact: true })
const prefix = 'relay:frontend-draft:'
const canQuit = (page) =>
  page.evaluate(() => dispatchEvent(new Event('relay:can-quit', { cancelable: true })))

function design(updated) {
  const notes = '<label>Notes<textarea value={notes} onChange={e=>edit(e.target.value)}/></label>'
  const next = '<label>Follow-up<input value={task} onChange={e=>setTask(e.target.value)}/></label>'
  return {
    name: updated ? 'Dispatch log' : 'Shipment log',
    summary: 'Record shipments and follow-ups.',
    apis: [],
    source: `function Workspace() {
      const [notes, edit] = React.useState('')
      const [task, setTask] = React.useState('')
      return <main><h1>${updated ? 'Dispatch' : 'Shipments'}</h1>
        ${updated ? next + notes : notes + next}
      </main>
    }`,
  }
}

async function drafts(page) {
  await button(page, /^Field drafts/).click()
  const box = history(page)
  await box.waitFor()
  return box
}

test(
  'deleting a tab-only field draft keeps the earlier saved copy across a layout change, later edits and restart',
  { timeout: 45000 },
  async (t) => {
    const relay = relayServer('temporary-field', { built: true })
    let context
    const errors = []
    t.after(async () => {
      await relay.cleanup(context)
      assert.deepEqual(errors, [])
    })
    const url = await relay.start()
    async function launch() {
      context = await chromium.launchPersistentContext(join(relay.home, 'profile'), {
        viewport: { width: 1152, height: 720 },
        env: relay.env,
      })
      context.setDefaultTimeout(6000)
      context.on('weberror', (e) => errors.push(e.error().message))
      await context.route('**/*', (route) =>
        new URL(route.request().url()).origin === url ? route.continue() : route.abort(),
      )
      await context.route(url + '/api/workspace-design', (route) => {
        const { request } = route.request().postDataJSON()
        return route.fulfill({ json: { design: design(request === 'Reorder fields') } })
      })
      return context.pages()[0]
    }
    const page = await launch()
    await page.goto(url + '/#personal')
    await button(page, 'Custom app').click()
    await field(page, 'App name').fill('Airfreight')
    await field(page, 'Describe your app').fill('Track shipments')
    await button(page, 'Continue to designer').click()
    await button(page, 'Build preview').click()
    await button(page, 'View preview').click()
    await button(page, 'Use this app').click()
    await field(page, 'Notes').fill(first)
    await button(page, /^Field drafts/).waitFor()

    // Let the same renderer continue editing an already durable draft.
    await page.evaluate((prefix) => {
      const set = Storage.prototype.setItem
      Storage.prototype.setItem = function (key, value) {
        if (key.startsWith(prefix)) throw new DOMException('Full', 'QuotaExceededError')
        return set.call(this, key, value)
      }
      window.restoreWrites = () => {
        Storage.prototype.setItem = set
      }
    }, prefix)
    await field(page, 'Notes').fill(temporary)
    await page.getByText(/only in this tab/).waitFor()
    assert.equal(await canQuit(page), false)
    await page.evaluate(() => window.restoreWrites())
    await button(page, 'Edit app').click()
    await field(page, 'Describe your workspace').fill('Reorder fields')
    await button(page, 'Update preview').click()
    await button(page, 'View preview').click()
    await button(page, 'Use this app').click()
    await page.getByRole('heading', { name: 'Dispatch', exact: true }).waitFor()

    const sibling = await context.newPage()
    await sibling.goto(url)
    const prior = await drafts(sibling)
    await prior.getByText(first, { exact: true }).waitFor()
    const selection = prior.getByLabel('Choose a draft')
    const originalId = await selection.inputValue()
    const local = await drafts(page)
    await local.getByText(temporary, { exact: true }).waitFor()
    const choices = local.getByLabel('Choose a draft')
    assert.equal(await choices.locator('option').count(), 2)
    assert.match(await choices.locator('option:checked').innerText(), /This tab/)
    assert.notEqual(await choices.inputValue(), originalId)
    await button(local, 'Remove this draft').click()
    await local.getByText(/Saved drafts will stay/).waitFor()
    await button(local, 'Delete draft').click()
    await page.getByText(/only in this tab/).waitFor({ state: 'hidden' })
    assert.equal(await canQuit(page), true)
    // The open sibling may still display its text after a deletion. Check the
    // committed ID and the ability to select and restore the actual copy.
    const saved = () =>
      sibling.evaluate(
        (prefix) =>
          Object.keys(localStorage)
            .filter((k) => k.startsWith(prefix))
            .map((k) => JSON.parse(localStorage.getItem(k)))
            .map((d) => [d.id, d.fields.map((f) => f.value)]),
        prefix,
      )
    assert.deepEqual(
      await saved(),
      [[originalId, [first]]],
      'the unreviewed durable copy must survive deletion of the temporary edit',
    )
    if (await local.isVisible()) await button(local, 'Close field drafts').click()
    await button(page, 'Previous session').click()
    await page.getByRole('heading', { name: 'Shipments', exact: true }).waitFor()
    // This is the original live recorder. It must start a fresh draft and
    // must not bring back the discarded note when another field changes.
    await field(page, 'Follow-up').fill(followUp)
    await selection.locator('option:nth-child(2)').waitFor({ state: 'attached' })
    assert.equal(await selection.inputValue(), originalId)
    assert.ok(await button(prior, 'Restore fields').isEnabled())
    const rows = await saved()
    assert.deepEqual(
      rows.find(([id]) => id === originalId),
      [originalId, [first]],
    )
    assert.deepEqual(rows.find(([id]) => id !== originalId)?.[1], [followUp])
    await context.close()
    await relay.stop()
    assert.equal(await relay.start(), url)

    const reopened = await launch()
    await reopened.goto(url)
    await reopened.getByRole('heading', { name: 'Dispatch', exact: true }).waitFor()
    const box = await drafts(reopened)
    const choose = box.getByLabel('Choose a draft')
    assert.equal(await choose.locator('option').count(), 2)
    await box.getByText(followUp, { exact: true }).waitFor()
    assert.equal(await box.getByText(temporary, { exact: true }).count(), 0)
    await choose.selectOption(originalId)
    await box.getByText(first, { exact: true }).waitFor()
    await button(box, 'Restore fields').press('Enter')
    await box.waitFor({ state: 'hidden' })
    assert.equal(await field(reopened, 'Notes').inputValue(), first)
    assert.equal(await field(reopened, 'Follow-up').inputValue(), '')
  },
)
