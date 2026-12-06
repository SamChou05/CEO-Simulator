// Source-bundled composer with offline snapshots and captured actions. No provider.
import assert from 'node:assert/strict'
import test from 'node:test'
import { detailsPage } from './helpers/details-page.mjs'

async function compose(t, tab) {
  const ui = await detailsPage(t)
  if (!ui) return
  const { page, errors } = ui
  t.after(() => assert.deepEqual(errors, []))
  const sender = { id: 'left', name: 'Lee', chat: [{ text: 'Private conversation' }] }
  const recipient = { id: 'right', name: 'Lee', accountId: 'work' }
  const work = { id: 'work', name: 'Office', provider: 'codex', online: true, signedIn: true }
  const task = {
    id: 'form',
    worker: sender.id,
    status: 'completed',
    title: 'Contact form',
    result: 'Form ready',
    files: 'src/form.ts',
    context: 'Private task details',
  }
  const p = {
    id: 'app',
    name: 'Shop',
    cwd: '/shop',
    branch: 'main',
    workers: [sender, recipient],
    tasks: [task],
    messages: [],
    issues: [],
  }
  const panel = {
    kind: 'message',
    worker: sender.id,
    source: recipient.id,
    tab,
    task: tab === 'handoff' ? task.id : undefined,
  }
  const show = () =>
    page.evaluate(
      ([s, panel]) => window.show([s.projects[0], panel, s]),
      [{ projects: [p], online: true, signedIn: true, accounts: [work] }, panel],
    )
  const button = (name) => page.getByRole('button', { name, exact: true })
  const field = (name) => page.getByRole('textbox', { name, exact: true })
  const events = () => page.evaluate(() => window.events.filter((e) => e.type))
  const preview = page.getByRole('region', { name: 'Recipient preview' })
  await show()
  return { page, sender, recipient, task, work, show, button, field, preview, events }
}

test('a phone handoff previews exact fields, preserves the draft and sends only on request', async (t) => {
  const app = await compose(t, 'handoff')
  if (!app) return
  const { page, sender, show, button, field, preview, events } = app
  await page.setViewportSize({ width: 320, height: 568 })
  await page.evaluate(() => (document.documentElement.dataset.theme = 'dark'))
  sender.cwd = '/shop-ui'
  sender.branch = 'ui'
  await show()
  await button('Preview').press('Enter')
  assert.ok(await button('Send handoff').isDisabled())
  await preview.getByText('Add the next step.').waitFor()
  await page.keyboard.press('Escape')
  assert.equal(await field('Result').inputValue(), 'Form ready')
  assert.equal(await field('Relevant files').inputValue(), 'src/form.ts')
  const text = '  Done.\n\n' + 'a'.repeat(1500) + '\n<em>exact</em>  '
  const files = '  src/' + 'b'.repeat(450) + '.tsx:42, src/form.ts  '
  const remaining = '  Check   the edits.\nRun tests.  '
  await field('Result').fill(text)
  await field('Relevant files').fill(files)
  await field('Remaining work').fill(remaining)
  await field('Relevant files').press('Enter')
  assert.deepEqual(await events(), [])
  await page.getByRole('checkbox', { name: /Deliver with next assignment/ }).check()
  await button('Preview').click()
  const rendered = await preview.innerText()
  assert.match(rendered, /You on behalf of Lee · left[\s\S]*Lee · right/)
  assert.match(rendered, /Next eligible assignment/)
  assert.match(rendered, /isolated branch ui at \/shop-ui/)
  assert.match(rendered, /Linked on the receipt · Contact form/)
  assert.doesNotMatch(rendered, /Private/)
  assert.deepEqual(await preview.locator('.rd-copy').allTextContents(), [
    text.trim(),
    files.trim(),
    remaining.trim(),
  ])
  assert.ok(
    await page
      .locator('.rd-body')
      .evaluate((n) => n.scrollWidth <= n.clientWidth && n.scrollHeight > n.clientHeight),
  )
  await preview.getByText(/chat history or file contents/).scrollIntoViewIfNeeded()
  for (const name of ['Edit', 'Cancel', 'Send handoff']) {
    assert.ok(
      await button(name).evaluate((el) => {
        const box = el.getBoundingClientRect()
        return box.left >= 0 && box.right <= innerWidth && box.bottom <= innerHeight
      }),
    )
  }
  await button('Edit').focus()
  await page.keyboard.down('Enter')
  await field('Result').and(page.locator(':focus')).waitFor()
  await page.keyboard.down('Enter')
  await page.keyboard.up('Enter')
  assert.equal(await field('Result').inputValue(), text)
  assert.equal(await field('Relevant files').inputValue(), files)
  assert.equal(await field('Remaining work').inputValue(), remaining)
  await button('Preview').click()
  assert.deepEqual(await events(), [])
  await button('Send handoff').press('Enter')
  const actions = await events()
  assert.equal(actions.length, 1)
  const { key, ...sent } = actions[0].data
  assert.ok(key)
  assert.deepEqual(sent, {
    exactAddress: true,
    from: 'left',
    to: 'right',
    kind: 'handoff',
    task: 'form',
    text: text.trim(),
    files: files.trim(),
    remaining: remaining.trim(),
    defer: true,
  })
})

test('preview follows template edits, question review, connection changes and a personal sender', async (t) => {
  const app = await compose(t, 'message')
  if (!app) return
  const { page, sender, recipient, task, work, show, button, field, preview, events } = app
  await page.setViewportSize({ width: 1280, height: 800 })
  await button('Templates').click()
  await button('Use template').click()
  const template = await field('Message').inputValue()
  assert.ok(template)
  await button('Preview').press('Space')
  assert.equal(await preview.locator('.rd-copy').textContent(), template)
  assert.doesNotMatch(await preview.innerText(), /File references|Contact form|separate checkout/i)
  recipient.provider = 'claude'
  await show()
  assert.equal(await preview.count(), 0)
  assert.ok(await button('Preview').isDisabled())
  assert.ok(await button('Send message').isDisabled())
  assert.equal(await field('Message').inputValue(), template)
  delete recipient.provider
  await show()
  await button('Handoff').click()
  await field('Remaining work').fill('Unsent next step')
  await page.getByRole('checkbox', { name: /Deliver with next assignment/ }).check()
  await button('Question').click()
  await field('Question').fill('Which version?')
  sender.run = { task: task.id, key: 'run', turn: 'first' }
  task.status = 'working'
  work.accountChanged = true
  await show()
  assert.ok(await button('Preview').isDisabled())
  await button('Use current source').click()
  await button('Preview').click()
  const question = await preview.innerText()
  assert.match(question, /Which version\?/)
  assert.match(question, /waits for a reply/)
  assert.match(question, /Question source · Contact form/)
  assert.doesNotMatch(question, /Unsent next step|Next eligible|Private/)
  await page
    .getByRole('status', { name: 'Recipient account' })
    .getByText(/Sign-in changed/)
    .waitFor()
  sender.run.turn = 'second'
  await show()
  assert.equal(await preview.count(), 0)
  assert.ok(await button('Send question').isDisabled())
  assert.equal(await field('Question').inputValue(), 'Which version?')
  await button('Use current source').click()
  await button('Preview').click()
  recipient.archived = true
  await show()
  assert.equal(await preview.count(), 0)
  assert.ok(await button('Send question').isDisabled())
  recipient.archived = false
  await show()
  await page.getByRole('combobox', { name: 'From', exact: true }).selectOption('')
  await button('Preview').click()
  assert.doesNotMatch(await preview.innerText(), /on behalf|Contact form|waits for a reply/)
  assert.deepEqual(await events(), [])
  await button('Send question').click()
  const actions = await events()
  assert.equal(actions.length, 1)
  const { key, ...sent } = actions[0].data
  assert.ok(key)
  assert.deepEqual(sent, {
    exactAddress: true,
    to: 'right',
    kind: 'question',
    text: 'Which version?',
    files: '',
    from: undefined,
    task: undefined,
    remaining: undefined,
  })
})
