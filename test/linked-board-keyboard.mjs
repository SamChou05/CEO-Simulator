import assert from 'node:assert/strict'
import test from 'node:test'
import { chromium } from 'playwright'
import { relayServer } from './helpers/relay-server.mjs'

const csv = [
  'id,kind,title,owner,status,dependencies',
  'east,task,Approve launch artwork,Maya,Pending,west',
  ...Array.from({ length: 9 }, (_, i) => 'r' + i + ',task,Check proof ' + i + ',Li,Pending'),
  'west,task,Approve launch artwork,Otis,Pending',
].join('\n')

const button = (root, name) => root.getByRole('button', { name, exact: true })

async function tabTo(page, target, key = 'Tab') {
  await target.waitFor()
  for (let i = 0; i < 60; i++) {
    if (await target.evaluate((el) => document.activeElement === el)) return
    await page.keyboard.press(key)
  }
  assert.fail(key + ' could not reach ' + target)
}

// No locator action that focuses or scrolls the moved card before checking it.
async function position(target) {
  return target.evaluate(async (el) => {
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))
    const { left, top, width, bottom } = el.getBoundingClientRect()
    const unobscured = (y) => el.contains(document.elementFromPoint(left + width / 2, y))
    return {
      focused: document.activeElement === el,
      visible: unobscured(top + 4) && unobscured(bottom - 4),
      top: Math.round(top),
      bottom: Math.round(bottom),
      active: document.activeElement.tagName,
    }
  })
}

test('Tasks board keyboard recovery after moving a card in the built app', async (t) => {
  const relay = relayServer('linked-board', { built: true })
  let browser
  t.after(() => relay.cleanup(browser))
  const origin = await relay.start()
  assert.equal((await relay.state()).online, false)
  browser = await chromium.launch({ env: relay.env })
  const page = await browser.newPage({ viewport: { width: 840, height: 560 } })
  page.setDefaultTimeout(7000)
  const unexpected = []
  page.on('pageerror', (e) => unexpected.push(e.message))
  await page.route('**/*', (route) => {
    const url = new URL(route.request().url())
    if (url.origin === origin && !url.pathname.endsWith('-assist')) return route.continue()
    unexpected.push(url.pathname)
    return route.abort()
  })
  await page.goto(origin + '/#start')
  await page.getByRole('textbox', { name: 'Message Relay' }).waitFor()
  const press = (key) => page.keyboard.press(key)
  await tabTo(page, button(page, 'Import a plan'))
  await press('Enter')
  const importer = page.locator('dialog.linked-import')
  await importer.getByLabel('Choose plan files', { exact: true }).setInputFiles({
    name: 'Launch.csv',
    mimeType: 'text/csv',
    buffer: Buffer.from(csv),
  })
  await tabTo(page, button(importer, 'Create workspace'))
  await press('Enter')
  const workspace = page.locator('dialog.linked-workspace')
  const tasks = button(workspace, 'Tasks')
  await tabTo(page, tasks)
  await press('Enter')
  const board = workspace.locator('.lk-board')
  const card = board.locator('.lk-item').filter({ hasText: 'Otis' })
  assert.match(await card.getAttribute('aria-label'), /Otis .*Launch.csv .*Line 12 .*Approve launch artwork/)
  const column = (name) => board.locator('section').filter({ has: page.getByRole('heading', { name }) })
  await tabTo(page, card)
  assert.equal(await column('Pending').locator('.lk-item').count(), 11)
  await press('Enter')
  const editor = page.locator('dialog.linked-record')
  await editor.getByRole('button', { name: /Maya .*Launch.csv .*Line 2 .*Approve launch artwork/ }).waitFor()
  const status = editor.getByRole('textbox', { name: 'Status', exact: true })
  await tabTo(page, status)
  await press('ControlOrMeta+a')
  await page.keyboard.type('Approved')
  await editor.getByText('Draft on this device', { exact: true }).waitFor()
  await tabTo(page, button(editor, 'Save changes'))
  await press('Enter')
  await editor.waitFor({ state: 'hidden' })
  await workspace.getByText('Record saved.', { exact: true }).waitFor()
  const moved = column('Approved').locator('.lk-item').filter({ hasText: 'Otis' })
  await moved.waitFor()
  assert.equal(await column('Pending').locator('.lk-item').filter({ hasText: 'Maya' }).count(), 1)

  await t.test('the moved card retains keyboard focus and is visible', async (t) => {
    const state = await position(moved)
    t.diagnostic(JSON.stringify(state))
    assert.ok(state.focused && state.visible, 'Expected focus on the unobscured Approved card')
  })

  await t.test('Escape cancels Undo, keeps Tasks open and restores focus to Undo', async () => {
    const undo = button(workspace, 'Undo last change')
    await tabTo(page, undo, 'Shift+Tab')
    await press('Enter')
    const review = workspace.locator('.lk-undo')
    await button(review, 'Cancel').waitFor()
    await press('Escape')
    await review.waitFor({ state: 'hidden' })
    assert.ok(await workspace.isVisible(), 'Escape exited the linked workspace')
    assert.equal(await tasks.getAttribute('aria-pressed'), 'true')
    assert.equal(await moved.count(), 1)
    assert.ok((await position(undo)).focused, 'Undo should receive focus after cancel')
    await press('Enter')
    await tabTo(page, button(review, 'Confirm undo'))
    await press('Enter')
    await workspace.getByText('Last change undone.', { exact: true }).waitFor()
    assert.equal(await column('Pending').locator('.lk-item').count(), 11)
    assert.equal(await moved.count(), 0)
  })
  assert.deepEqual(unexpected, [])
})
