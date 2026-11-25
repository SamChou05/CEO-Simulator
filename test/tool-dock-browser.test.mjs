// Real panel stack and keyboard handling, with offline snapshots and simulated Git reads.
import assert from 'node:assert/strict'
import test from 'node:test'
import { chatProject } from './helpers/chat-project.mjs'

async function setup(t) {
  const app = await chatProject(t, ({ p }) => {
    p.usage = {
      limits: { concurrent: 2, turns: 30, peer: 4 },
      limitRevision: 1,
      workers: [],
      roots: [],
      waits: [],
    }
  })
  if (!app) return
  const { page, button, actions, errors } = app
  t.after(() => {
    assert.deepEqual(errors, [])
    assert.deepEqual(actions, [])
  })
  const panel = page.getByRole('dialog')
  const grip = page.getByRole('group', { name: 'Move panel' })
  const edge = page.getByRole('separator', { name: 'Resize panel' })
  const open = async (name) => {
    await page.keyboard.press('ControlOrMeta+Shift+p')
    await button(name).click()
    await page.getByRole('group', { name: 'Panel layout' }).waitFor()
    assert.equal(await panel.getAttribute('aria-modal'), 'true')
    assert.ok(await page.locator('main').evaluate((el) => el.inert))
  }
  const drag = async (target, dx, dy = 0) => {
    const { x, y, width, height } = await target.boundingBox()
    await page.mouse.move(x + width / 2, y + height / 2)
    await page.mouse.down()
    await page.mouse.move(x + width / 2 + dx, y + height / 2 + dy, { steps: 4 })
  }
  async function dock(side, width) {
    await edge.and(page.locator('[aria-valuenow="' + width + '"]')).waitFor()
    const { width: screen, height } = page.viewportSize()
    assert.deepEqual(await panel.boundingBox(), {
      x: side === 'left' ? 0 : screen - width,
      y: 0,
      width,
      height,
    })
    const boundary = await edge.boundingBox()
    assert.equal(side === 'left' ? boundary.x + boundary.width : screen - boundary.x, width)
    assert.equal(await button('Dock panel ' + side).getAttribute('aria-pressed'), 'true')
    assert.equal(await panel.getAttribute('aria-modal'), 'true')
  }
  return { ...app, panel, grip, edge, open, drag, dock }
}

test('Preview moves and resizes over a chat without replacing the URL, selection or keyboard targets', async (t) => {
  const app = await setup(t)
  if (!app) return
  const { page, button, open, drag, dock, panel, grip, edge } = app
  await button('Open Ari conversation').click()
  const chat = page.getByRole('textbox', { name: 'Message Ari', exact: true })
  const draft = 'Review the release notes first.'
  await chat.fill(draft)
  await chat.evaluate((el) => el.setSelectionRange(7, 15, 'backward'))
  const original = await chat.elementHandle()
  const restore = async () => {
    await chat.waitFor()
    assert.equal(await chat.inputValue(), draft)
    assert.ok(await chat.evaluate((el, old) => el === old && el === document.activeElement, original))
    assert.deepEqual(
      await chat.evaluate((el) => [el.selectionStart, el.selectionEnd, el.selectionDirection]),
      [7, 15, 'backward'],
    )
  }

  await open('Preview')
  const address = page.getByLabel('Dev server URL')
  const url = 'http://127.0.0.1:39199/private'
  await address.fill(url)
  const before = await address.elementHandle()
  const center = await panel.boundingBox()
  await drag(grip, 52, -12)
  await page.mouse.up()
  await grip.press('ArrowDown')
  await grip.press('Shift+ArrowLeft')
  const moved = { ...center, x: center.x + 12, y: center.y - 2 }
  assert.deepEqual(await panel.boundingBox(), moved)
  await button('Dock panel right').press('Enter')
  await dock('right', 680)
  await drag(edge, -65)
  await dock('right', 745)
  await page.keyboard.press('Escape')
  await page.mouse.up()
  await dock('right', 680)
  await edge.press('Shift+ArrowLeft')
  await dock('right', 720)
  await button('Dock panel left').click()
  await drag(edge, 55)
  await page.mouse.up()
  await dock('left', 775)
  await button('Full view').press('Space')
  assert.deepEqual(await panel.boundingBox(), { x: 0, y: 0, ...page.viewportSize() })
  await button('Restore panel').press('Enter')
  await dock('left', 775)
  await page.setViewportSize({ width: 698, height: 640 })
  await dock('left', 650)
  await edge.press('End')
  await page.setViewportSize({ width: 320, height: 646 })
  await grip.waitFor()
  assert.equal(await edge.count(), 0)
  assert.ok(await button('Full view').evaluate((el) => el === document.activeElement))
  const narrow = await panel.boundingBox()
  assert.ok(
    narrow.x >= 0 && narrow.x + narrow.width <= 320 && narrow.y >= 0 && narrow.y + narrow.height <= 646,
  )
  assert.ok((await button('Back').boundingBox()).x + 78 <= (await grip.boundingBox()).x)
  await page.setViewportSize({ width: 1320, height: 820 })
  await dock('left', 775)
  assert.equal(await address.inputValue(), url)
  assert.ok(await address.evaluate((el, old) => el === old, before))
  await button('Back').click()
  await restore()
  await open('Preview')
  await address.waitFor()
  await dock('left', 775)
  await button('Float panel').click()
  assert.deepEqual(await panel.boundingBox(), moved)
  await grip.press('Enter')
  assert.deepEqual(await panel.boundingBox(), center)
  await grip.press('Shift+Tab')
  assert.ok(await button('Back').evaluate((el) => el === document.activeElement))
  await page.keyboard.press('Escape')
  await restore()
  const stored = await page.evaluate(() => JSON.parse(localStorage.getItem('relay:tool-dock:v1:preview')))
  assert.deepEqual(stored, { position: 'float', full: false, width: 775, x: 0, y: 0 })
})

test('Usage and Git keep independent placements, form edits and the same Git read through layout changes', async (t) => {
  const app = await setup(t)
  if (!app) return
  const { page, open, button, edge, dock, panel } = app
  const reads = []
  await page.route('**/api/action', (route) => {
    const { type } = route.request().postDataJSON()
    if (!['changes', 'diff'].includes(type)) return route.fallback()
    reads.push(type)
    const result =
      type === 'changes'
        ? {
            cwd: '/fixture',
            branch: 'main',
            revision: 'c'.repeat(40),
            files: [
              { path: 'src/dialog.ts', status: 'modified', additions: 1, deletions: 1, unstaged: true },
            ],
          }
        : { diff: '@@ -1 +1 @@\n-closeAll()\n+closeDialog()\n' }
    return route.fulfill({ json: { result } })
  })
  await open('Usage')
  const turns = page.getByRole('spinbutton', { name: 'Concurrent turns' })
  await turns.fill('3')
  await button('Dock panel right').click()
  await edge.press('Home')
  await dock('right', 480)
  const limits = await page.locator('.usage-limits').boundingBox()
  const stats = await page.locator('.usage-monitor').boundingBox()
  assert.ok(limits.y >= stats.y + stats.height - 1)
  await button('Full view').click()
  assert.equal(await turns.inputValue(), '3')
  await button('Restore panel').click()
  await page.mouse.click(20, 30)
  await panel.waitFor({ state: 'hidden' })

  await open('Changes')
  await page.locator('.git-diff').waitFor()
  assert.equal(await button('Float panel').getAttribute('aria-pressed'), 'true')
  const filter = page.getByPlaceholder('Filter files…')
  await filter.fill('dialog')
  await button('Dock panel left').click()
  await edge.press('End')
  await dock('left', 1272)
  await edge.press('Enter')
  await dock('left', 840)
  await button('Full view').click()
  assert.equal(await filter.inputValue(), 'dialog')
  assert.deepEqual(reads, ['changes', 'diff'])
  await button('Close Git changes').click()
  await open('Usage')
  await dock('right', 480)
  await button('Close').click()

  // A bad preference and a failed write cannot block the next tool or its controls.
  await page.evaluate(() => {
    const key = 'relay:tool-dock:v1:usage'
    localStorage.setItem(key, '{')
    const set = Storage.prototype.setItem
    Storage.prototype.setItem = function (name, value) {
      if (name === key) throw new Error('Storage unavailable')
      set.call(this, name, value)
    }
  })
  await open('Usage')
  assert.equal(await button('Float panel').getAttribute('aria-pressed'), 'true')
  await button('Dock panel left').click()
  await dock('left', 680)
})
