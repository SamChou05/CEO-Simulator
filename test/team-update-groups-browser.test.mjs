import assert from 'node:assert/strict'
import test from 'node:test'
import { chatProject } from './helpers/chat-project.mjs'

const accounts = ['Default', 'Studio', 'Writer'].map((name, i) => ({
  id: name.toLowerCase(),
  name,
  provider: i === 2 ? 'claude' : 'codex',
  online: i !== 1,
  signedIn: true,
  models: [],
}))
const text = '  Please review these timestamps.\nKeep all three examples.  '

async function setup(t, customize) {
  const app = await chatProject(t, (data) => {
    data.first.accountId = 'studio'
    data.first.queuePaused = true
    data.p.workers.find((w) => w.id === 'text').accountId = 'writer'
    customize?.(data)
  })
  if (!app) return
  const { page, p, button, errors } = app
  t.after(() => assert.deepEqual(errors, []))
  const key = 'relay:map-groups:v1:' + JSON.stringify([p.id, false])
  const publish = (profiles = accounts) =>
    page.evaluate((state) => window.publish(state), {
      projects: [p],
      accounts: profiles,
      online: true,
      signedIn: true,
      models: [],
    })
  const store = (groups) =>
    page.evaluate(
      ([key, groups]) => {
        localStorage.setItem(key, JSON.stringify(groups))
        window.dispatchEvent(new StorageEvent('storage', { key }))
      },
      [key, groups],
    )
  const map = page.locator('.team-map')
  const control = (name) => map.getByRole('button', { name, exact: true })
  await control('Focus Ari').waitFor()
  await publish()
  const share = button('Share team update')
  const direct = page.getByRole('textbox', { name: 'Message', exact: true })
  async function compose() {
    await control('Focus Ari').click()
    await map.locator('.mi-actions').getByRole('button', { name: 'Message', exact: true }).click()
    await direct.fill('Keep this direct draft private')
    await share.click()
    await update.fill(text)
  }
  const edit = page.locator('.rd-team')
  const update = edit.getByRole('textbox', { name: 'Update' })
  const picker = edit.getByRole('combobox', { name: 'Saved Map groups' })
  const selected = edit.getByRole('checkbox', { checked: true })
  const box = (name) => edit.getByRole('checkbox', { name })
  const review = button('Review update')
  const queue = button('Queue update')
  return {
    ...app,
    publish,
    store,
    map,
    control,
    compose,
    share,
    direct,
    edit,
    update,
    picker,
    selected,
    box,
    review,
    queue,
  }
}

test('Map → Team update appends exact saved members, preserves both drafts, and queues only after a fresh review', async (t) => {
  const ui = await setup(t)
  if (!ui) return
  const {
    page,
    button,
    control,
    compose,
    share,
    direct,
    edit,
    update,
    picker,
    selected,
    box,
    review,
    queue,
    actions,
    first,
    second,
    ari,
    scout,
  } = ui
  await page.setViewportSize({ width: 320, height: 568 })
  await control('Find agents by account').click()
  await button('Select agents').click()
  const search = page.getByRole('searchbox', { name: 'Search accounts and agents' })
  for (const term of ['Ari', '111111', '222222']) {
    await search.fill(term)
    await search.press('Enter')
  }
  await button('Save group').click()
  const name = page.getByRole('textbox', { name: 'Group name' })
  await name.fill('Frontend')
  await name.press('Enter')
  await button('Show group Frontend').waitFor()
  await page.keyboard.press('Escape')
  await search.press('Escape')
  await compose()
  await box(/Scout Park/).check()
  await box(/Ari/).check()
  await picker.selectOption('Frontend')
  assert.equal(await review.count(), 0)
  const preview = edit.getByRole('list', { name: 'Group preview' })
  assert.equal(await preview.getByRole('listitem').count(), 3)
  assert.match(await preview.innerText(), /Queue paused/)
  assert.match(await preview.innerText(), /Studio · Offline/)
  await button('Cancel preview').click()
  assert.equal(await selected.count(), 2)
  assert.equal(await update.inputValue(), text)
  await picker.selectOption('Frontend')
  await button('Add 2 recipients').press('Enter')
  assert.equal(await selected.count(), 4)
  await button('Back to message').click()
  assert.equal(await direct.inputValue(), 'Keep this direct draft private')
  await share.click()
  assert.equal(await update.inputValue(), text)
  await review.press('Enter')
  assert.equal(await edit.getByRole('listitem').count(), 4)
  assert.ok(await edit.getByText(first.id, { exact: true }).isVisible())
  await button('Edit update').click()
  await box(/222222/).uncheck()
  assert.equal(await queue.count(), 0)
  await review.click()
  assert.deepEqual(actions, [])
  assert.equal(await edit.getByRole('listitem').count(), 3)
  assert.doesNotMatch(await edit.innerText(), new RegExp(second.id))
  assert.ok(await edit.evaluate((el) => el.scrollWidth <= el.clientWidth + 1))
  const sent = page.waitForRequest((req) => req.url().endsWith('/api/action'))
  await queue.click()
  const body = (await sent).postDataJSON()
  assert.ok(body.key)
  assert.deepEqual(body, {
    type: 'sendUpdate',
    key: body.key,
    project: ui.p.id,
    text: text.trim(),
    recipients: [scout, ari, first].map(({ id, name, role }) => ({ id, name, role })),
  })
})

test('Cannot partially import an unavailable, ambiguous or oversized saved group', async (t) => {
  const ui = await setup(t, ({ p, second }) => {
    p.workers.push(
      { ...second, archived: true },
      { ...second, id: 'gone', accountId: 'removed' },
      ...Array.from({ length: 50 }, (_, i) => ({ ...second, id: 'e' + i, name: 'Extra ' + i })),
    )
  })
  if (!ui) return
  const { page, store, compose, box, picker, edit, button, selected, actions, update, first, second, ari } =
    ui
  await page.setViewportSize({ width: 320, height: 568 })
  await store([
    { name: 'Unavailable', ids: [first.id, second.id, ari.id, 'text', 'old', 'gone', 'absent'] },
    { name: 'Duplicate', ids: [first.id, first.id] },
    { name: 'Full', ids: Array.from({ length: 50 }, (_, i) => 'e' + i) },
  ])
  await compose()
  assert.equal(await box(/Text only/).count(), 0)
  await box(/Scout Park/).check()
  await picker.selectOption('Unavailable')
  const preview = edit.getByRole('list', { name: 'Group preview' })
  for (const reason of [
    'Missing agent',
    'Archived',
    'Claude text only',
    'Account unavailable',
    'Duplicate agent ID',
  ])
    assert.ok((await preview.innerText()).includes(reason))
  assert.ok(await button('Add group').isDisabled())
  await picker.selectOption('Duplicate')
  await page.getByText(/IDs are missing or duplicated/).waitFor()
  assert.ok(await button('Add group').isDisabled())
  await picker.selectOption('Full')
  await page.getByText(/exceed 50/).waitFor()
  assert.ok(await button('Add group').isDisabled())
  await button('Cancel preview').click()
  assert.equal(await selected.count(), 1)
  assert.equal(await update.inputValue(), text)
  assert.deepEqual(actions, [])
})

test('Changes to saved members, recipient accounts and sign-in invalidate the applicable selection', async (t) => {
  const ui = await setup(t)
  if (!ui) return
  const {
    page,
    store,
    publish,
    compose,
    picker,
    button,
    first,
    second,
    ari,
    selected,
    update,
    review,
    queue,
    actions,
  } = ui
  const group = { name: 'Frontend', ids: [ari.id, first.id, second.id] }
  await page.setViewportSize({ width: 640, height: 360 })
  await compose()
  assert.equal(await picker.count(), 0)
  await store([group])
  await picker.selectOption('Frontend')
  await store([{ ...group, ids: [ari.id, first.id] }])
  await page.getByText(/group or its members changed/).waitFor()
  assert.equal(await selected.count(), 0)
  await store([group])
  await picker.selectOption('Frontend')
  const add = button('Add 3 recipients')
  assert.ok(
    await add.evaluate((el) => {
      const r = el.getBoundingClientRect()
      return el.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2))
    }),
  )
  await add.click()
  await review.click()
  await queue.waitFor()
  first.accountId = 'default'
  await publish()
  await button('Keep 2 selected').waitFor()
  assert.equal(await queue.count(), 0)
  assert.equal(await update.inputValue(), text)
  assert.ok(await review.isDisabled())
  first.accountId = 'studio'
  await publish()
  assert.equal(await selected.count(), 2)
  await picker.selectOption('Frontend')
  await button('Add 1 recipient').click()
  await review.click()
  await queue.waitFor()
  await publish(accounts.map((a) => (a.id === 'studio' ? { ...a, accountChanged: true } : a)))
  await button('Keep 2 selected').click()
  await review.click()
  assert.equal(await page.getByRole('listitem').count(), 2)
  assert.deepEqual(actions, [])
})
