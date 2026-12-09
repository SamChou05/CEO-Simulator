// Offline Chromium, two synthetic projects sharing agent IDs and names.
import assert from 'node:assert/strict'
import test from 'node:test'
import { chatProject } from './helpers/chat-project.mjs'

const long = 'Interface review and implementation engineer'
const ids = ['worker-111111', 'worker-222222', 'zoe', 'ana']
const labels = [long + ' · 111111', long + ' · 222222', 'Zoe', 'Ana']

async function setup(t) {
  const app = await chatProject(t, ({ p }) => {
    p.id = 'garden'
    p.workers = ids.map((id, i) => ({
      id,
      name: i < 2 ? long : labels[i],
      skin: i,
      role: 'Engineer',
      lead: i === 1,
      chat: [],
    }))
    p.events = [{ id: 'evt', worker: ids[1], at: 2, kind: 'note', text: 'Ready' }]
  })
  if (!app) return
  const { page, p, actions, errors } = app
  const other = { ...p, id: 'ops', name: 'Ops', cwd: '/ops' }
  const state = { projects: [p, other], online: true, signedIn: true, models: [] }
  const publish = () => page.evaluate((snapshot) => window.publish(snapshot), state)
  await page.locator('.sidebar').waitFor()
  await publish()
  const [tab] = await Promise.all([
    page.waitForEvent('popup'),
    page.evaluate(() => {
      window.open('about:blank', '_blank')
    }),
  ])
  await page.bringToFront()
  t.after(() => {
    assert.deepEqual(errors, [])
    assert.deepEqual(actions, [])
  })
  const prefs = () => page.evaluate(() => JSON.parse(localStorage.getItem('relay:prefs')))
  const update = (patch, project) =>
    tab.evaluate(
      ([patch, project]) => {
        const key = 'relay:prefs'
        const next = { ...JSON.parse(localStorage.getItem(key) || '{}'), ...patch }
        if (project) Object.assign(next.projectViews.garden, project)
        localStorage.setItem(key, JSON.stringify(next))
      },
      [patch, project],
    )
  const pins = ids.slice(0, 3)
  await update({ sidebarWidth: 200, sort: 'name', projectViews: { garden: { pins }, ops: { pins } } })
  const panel = (name) => page.locator('.side-project').filter({ hasText: name })
  const option = (i, name = 'Garden') =>
    panel(name).getByRole('button', { name: 'Options for agent ' + labels[i], exact: true })
  const order = async (name = 'Garden') =>
    (
      await panel(name)
        .locator('.agent-link .tree-menu')
        .evaluateAll((rows) => rows.map((row) => row.getAttribute('aria-label')))
    ).map((label) => labels.indexOf(label.slice('Options for agent '.length)))
  const item = (name) => page.getByRole('menuitem', { name, exact: true })
  const row = page.getByRole('toolbar', { name: 'Pinned chats' })
  const pin = (i) => row.getByRole('button', { name: 'Open pinned chat with ' + labels[i], exact: true })
  const strip = async () =>
    (
      await row.locator('button').evaluateAll((rows) => rows.map((row) => row.getAttribute('aria-label')))
    ).map((name) => labels.indexOf(name.slice('Open pinned chat with '.length)))
  const hide = () => page.getByTitle('Hide sidebar').click()
  const show = () => page.getByTitle('Show sidebar').click()
  await option(0).waitFor()
  await panel('Garden').locator('.agent-link .lucide-pin').first().waitFor()
  return { ...app, prefs, update, option, order, item, hide, show, row, pin, strip, panel, publish }
}

test('Moving sidebar pins keeps keyboard focus and changes only the intended project and pinned order', async (t) => {
  const ui = await setup(t)
  if (!ui) return
  const { page, prefs, update, option, order, item, hide, show, strip, pin, panel } = ui
  assert.deepEqual(await order(), [0, 1, 2, 3])
  const second = option(1)
  await second.press('Enter')
  await page.keyboard.press('Home')
  await page.keyboard.press('ArrowDown')
  await item('Move up').and(page.locator(':focus')).waitFor()
  const title = page.getByRole('menu').locator('small')
  assert.ok(await title.evaluate((el) => el.clientWidth >= el.scrollWidth))
  await page.keyboard.press('Enter')
  await second.and(page.locator(':focus')).waitFor()
  assert.deepEqual(await order(), [1, 0, 2, 3])
  assert.deepEqual(await order('Ops'), [0, 1, 2, 3])
  assert.equal((await prefs()).sort, 'name')
  assert.deepEqual((await prefs()).projectViews.garden.pinOrder, [ids[1], ids[0], ids[2]])
  assert.equal((await prefs()).projectViews.ops.pinOrder, undefined)

  const move = (a, b) =>
    panel('Garden').locator('.agent-link').nth(a).dragTo(panel('Garden').locator('.agent-link').nth(b))
  await move(2, 0)
  assert.deepEqual(await order(), [2, 1, 0, 3])
  await move(2, 3)
  assert.deepEqual(await order(), [2, 1, 0, 3])
  await hide()
  await pin(2).waitFor()
  assert.deepEqual(await strip(), [2, 1, 0])
  await show()
  await update({ sort: 'recent' })
  await second.click()
  await item('Unpin agent').click()
  await second.and(page.locator(':focus')).waitFor()
  assert.deepEqual((await prefs()).projectViews.garden.pinOrder, [ids[2], ids[0]])
  await second.press('Enter')
  await item('Pin agent').press('Enter')
  assert.deepEqual(await order(), [2, 0, 1, 3])
  assert.deepEqual(await order('Ops'), [1, 0, 2, 3])
  await second.press('Enter')
  await item('Follow agent sort').press('Enter')
  assert.deepEqual(await order(), [1, 0, 2, 3])
  assert.equal((await prefs()).projectViews.garden.pinOrder, undefined)
  assert.equal((await prefs()).sort, 'recent')
})

test('Changing pins in another tab preserves separate drafts, qualifiers and small-screen strip navigation', async (t) => {
  const ui = await setup(t)
  if (!ui) return
  const { page, update, option, hide, show, pin, strip, panel } = ui
  await hide()
  await pin(1).click()
  const draft = page.getByRole('textbox', { name: 'Message ' + labels[1], exact: true })
  await draft.fill('Only in Garden.')
  await page.keyboard.press('Escape')
  await show()
  await option(1).focus()
  const link = panel('Garden').locator('.agent-link').nth(1)
  await link.locator('.has-draft').waitFor()
  assert.equal(await panel('Ops').locator('.has-draft').count(), 0)
  assert.ok(
    await link
      .locator('.agent-main .tree-identity bdi')
      .evaluate((el) => el.clientWidth >= el.scrollWidth && el.textContent.includes('222222')),
  )
  await panel('Ops').locator('.project-name').click()
  await hide()
  assert.doesNotMatch(await pin(1).getAttribute('aria-description'), /Unsent/)
  await pin(1).click()
  assert.equal(await draft.inputValue(), '')
  await draft.fill('Only in Ops.')
  await page.keyboard.press('Escape')
  await show()
  await panel('Garden').locator('.project-name').click()
  await hide()
  await page.setViewportSize({ width: 320, height: 568 })
  for (const i of [0, 1]) {
    const tag = pin(i).locator('bdi').last()
    assert.match(await tag.innerText(), new RegExp(ids[i].slice(-6)))
    assert.ok(
      await tag.evaluate((el) => {
        const box = el.getBoundingClientRect()
        return el.clientWidth >= el.scrollWidth && box.left >= 0 && box.right <= innerWidth
      }),
    )
  }
  await pin(0).press('End')
  await pin(2).and(page.locator(':focus')).waitFor()
  await page.keyboard.press('Tab')
  await page.keyboard.press('Shift+Tab')
  await pin(2).and(page.locator(':focus')).waitFor()
  await update({ sort: 'status' }, { pinOrder: [ids[2], ids[1], ids[0]] })
  await page.waitForFunction(() =>
    document.querySelector('.pinned-chats button')?.getAttribute('aria-label').endsWith('Zoe'),
  )
  assert.deepEqual(await strip(), [2, 1, 0])
  assert.ok(await pin(2).evaluate((el) => el === document.activeElement))
  assert.ok(await pin(2).evaluate((el) => el.getBoundingClientRect().left >= 0))
  await update({}, { pinOrder: [ids[0], ids[0], true] })
  await page.waitForFunction(() =>
    document.querySelector('.pinned-chats button')?.getAttribute('aria-label').endsWith('111111'),
  )
  assert.deepEqual(await strip(), [0, 1, 2])
  await pin(1).press('Enter')
  assert.equal(await draft.inputValue(), 'Only in Garden.')
})
