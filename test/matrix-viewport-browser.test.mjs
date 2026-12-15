import assert from 'node:assert/strict'
import test from 'node:test'
import { chatProject } from './helpers/chat-project.mjs'
import { start } from './helpers/team-project.mjs'

// A paused, synthetic workspace. Exercise the real app fonts and native
// dialog, including a direction at the far corner of a 40-person matrix.
test('Matrix keeps namesake tags and Pending actions visible across phone rotations', async (t) => {
  const app = await start(t)
  if (!app) return
  const { p, relay, page, map, button, assignment, errors, actions } = app
  await assignment.waitFor()
  const name = 'Frontend accessibility specialist'
  p.workers = Array.from({ length: 40 }, (_, index) => ({
    id: 'agent-' + String(index).padStart(5, '0'),
    name: index >= 38 ? name : index ? 'Engineer ' + index : 'Ada',
    role: 'Reviewer',
    skin: index % 6,
    chat: [],
  }))
  const at = Date.now() - 1000
  p.messages = [
    {
      id: 'check',
      from: p.workers[39].id,
      to: p.workers[38].id,
      kind: 'question',
      text: 'Can you verify these controls?',
      state: 'received',
      at,
      receivedAt: at + 10,
    },
  ]
  await page.evaluate((snapshot) => window.publish(snapshot), relay.snapshot())
  await button('Map').click()
  await button('Rules', map).click()
  const trigger = button('Connection matrix', map)
  await trigger.press('Enter')
  const dialog = page.getByRole('dialog', { name: 'Connection matrix' })
  const control = (name) => button(name, dialog)
  const settle = () =>
    page.evaluate(async () => {
      await document.fonts.ready
      await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))
    })
  await control('Ada → Engineer 1 · No rule').and(page.locator(':focus')).waitFor()
  await page.keyboard.press('End')
  await page.setViewportSize({ width: 320, height: 568 })
  await settle()
  const first = dialog.locator('.matrix-person').first().locator('bdi')
  assert.equal(await first.innerText(), 'Ada')
  assert.ok(await first.evaluate((el) => el.clientWidth === el.scrollWidth))
  await control('Pending').tap()
  await control('Next pending direction').press('Enter')

  async function verify(expected) {
    await settle()
    const info = await dialog.evaluate((root) => {
      const tags = [...root.querySelectorAll('.matrix-person small')]
      const controls = root.querySelectorAll(
        '.matrix-header button, .matrix-jump button, footer button, [aria-selected="true"] button',
      )
      const hidden = [...tags, ...controls].filter((el) => {
        const box = el.getBoundingClientRect()
        return !el.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2))
      })
      return {
        tags: tags.map((tag) => tag.textContent),
        clipped: tags.some(
          (tag) => tag.getBoundingClientRect().right > tag.parentElement.getBoundingClientRect().right + 1,
        ),
        hidden: hidden.map((el) => el.getAttribute('aria-label') || el.innerText),
        overflow: [root.scrollWidth - root.clientWidth, root.scrollHeight - root.clientHeight],
      }
    })
    assert.deepEqual(info, { tags: expected, clipped: false, hidden: [], overflow: [0, 0] })
  }
  const direction = ['-00039', '-00038']
  await verify(direction)
  for (const [width, height] of [
    [568, 320],
    [320, 320],
    [640, 360],
    [390, 844],
  ]) {
    await page.setViewportSize({ width, height })
    await verify(direction)
    await control('Swap sender and recipient').tap()
    await verify([...direction].reverse())
    await control('Swap sender and recipient').press('Enter')
    await verify(direction)
    assert.ok(await control('Oldest pending').isVisible())
  }
  await control('Close matrix').tap()
  await dialog.waitFor({ state: 'hidden' })
  assert.deepEqual(errors, [])
  assert.deepEqual(actions, [])
})

test('Messages keeps Matrix, filter and zoom usable alongside Reset and a large history', async (t) => {
  const app = await chatProject(t, ({ p, ari, scout }) => {
    p.workers = [
      ari,
      scout,
      ...Array.from({ length: 38 }, (_, i) => ({
        id: 'peer-' + i,
        name: 'Peer ' + i,
        role: 'Reviewer',
        skin: i % 6,
        chat: [],
      })),
    ]
    p.tasks = [{ id: 't', worker: ari.id, title: 'Build', status: 'completed', at: 1, deps: [] }]
    p.messages = Array.from({ length: 100 }, (_, i) => ({
      id: 'm-' + i,
      at: 10 + i,
      kind: 'message',
      text: 'Ready',
      state: 'received',
      receivedAt: 1000 + i,
      from: ari.id,
      to: scout.id,
      fromAccount: 'default',
      toAccount: 'default',
      completionRule: 'rule',
      task: 't',
    }))
  })
  if (!app) return
  const { page, errors, actions } = app
  const map = page.locator('.team-map')
  const button = (name) => map.getByRole('button', { name, exact: true })
  await button('Messages').click()
  const tools = map.getByRole('group', { name: 'Map tools' })
  const filter = tools.getByRole('combobox', { name: 'Filter messages' })
  await filter.selectOption('Automatic')
  assert.equal(await tools.locator('.map-message-filter b').textContent(), '99+')
  await button('Move Ari').press('ArrowLeft')
  await button('Reset layout').waitFor()

  async function verify(width, height) {
    await page.setViewportSize({ width, height })
    const problems = await tools.evaluate(async (bar) => {
      await document.fonts.ready
      await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))
      const problems = []
      if (bar.clientHeight >= 48 || bar.scrollWidth > bar.clientWidth) problems.push('overflow')
      for (const el of bar.querySelectorAll('button, select')) {
        const rect = el.getBoundingClientRect()
        const hit = document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2)
        if (!el.contains(hit) || rect.width < 24 || rect.height < 24)
          problems.push(el.getAttribute('aria-label'))
      }
      for (const el of bar.querySelectorAll('.map-message-filter span, .map-zoom-value')) {
        if (!el.clientWidth || el.scrollWidth > el.clientWidth) problems.push(el.textContent)
      }
      return problems
    })
    assert.deepEqual(problems, [], width + 'px')
  }
  // The sidebars and overview toggle leave less room than the window width.
  await verify(1320, 820)
  await verify(850, 700)
  await verify(568, 320)
  await verify(460, 568)
  await verify(320, 568)
  const trigger = button('Connection matrix')
  await trigger.click()
  const dialog = page.getByRole('dialog', { name: 'Connection matrix' })
  await dialog.waitFor()
  await page.keyboard.press('Escape')
  await dialog.waitFor({ state: 'hidden' })
  assert.equal(await filter.inputValue(), 'Automatic')
  await button('Reset layout').click()
  await button('Reset layout').waitFor({ state: 'hidden' })
  await verify(320, 568)
  assert.deepEqual(errors, [])
  assert.deepEqual(actions, [])
})

test('Matrix owns Escape after a focused receipt changes or a pending jump becomes disabled', async (t) => {
  const app = await chatProject(t, ({ p, ari, scout, first }) => {
    p.workers = [ari, scout, first]
    const question = (from, to, at) => ({
      id: 'ask-' + at,
      from: from.id,
      to: to.id,
      at,
      kind: 'question',
      text: 'Ready?',
      state: 'received',
      receivedAt: at + 1,
    })
    p.messages = [question(ari, scout, 20), question(scout, first, 10)]
  })
  if (!app) return
  const { page, p, publish, errors, actions } = app
  const map = page.locator('.team-map')
  const button = (name, root = map) => root.getByRole('button', { name, exact: true })
  await button('Messages').click()
  await button('Open Ari conversation').click()
  const draft = page.getByRole('textbox', { name: 'Message Ari', exact: true })
  await draft.fill('Keep this unsent review')
  const trigger = button('Connection matrix')
  const dialog = page.getByRole('dialog', { name: 'Connection matrix' })
  const close = async () => {
    // A detached button can leave focus on body. Escape would then also
    // reach the global shortcut that closes the chat underneath the dialog.
    const inside = await dialog.evaluate((el) => el.contains(document.activeElement))
    await page.keyboard.press('Escape')
    await dialog.waitFor({ state: 'hidden' })
    assert.ok(await draft.isVisible())
    assert.equal(await draft.inputValue(), 'Keep this unsent review')
    assert.ok(inside)
  }

  await trigger.press('Enter')
  await button('Latest receipt', dialog).focus()
  p.messages.unshift({ ...p.messages[0], id: 'new', kind: 'message', text: 'Ready.', at: 30, receivedAt: 31 })
  await publish()
  await button('Ari → Scout Park · 2 messages', dialog).waitFor()
  await close()

  await trigger.press('Enter')
  await button('Pending', dialog).click()
  await dialog.getByText('2 pending · 2 directions').waitFor()
  const jump = button('Next pending direction', dialog)
  await jump.focus()
  Object.assign(
    p.messages.find((m) => m.id === 'ask-10'),
    { state: 'acted', actedAt: 40, result: 'Yes.' },
  )
  await publish()
  await dialog.getByText('1 pending · 1 direction').waitFor()
  assert.ok(await jump.isDisabled())
  await close()
  assert.deepEqual(errors, [])
  assert.deepEqual(actions, [])
})
