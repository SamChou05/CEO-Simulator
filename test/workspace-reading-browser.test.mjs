import assert from 'node:assert/strict'
import test from 'node:test'
import { chatProject } from './helpers/chat-project.mjs'

test('Chat and code sizes restore independently without changing transcript or source selection', async (t) => {
  const long = 'x'.repeat(150)
  const codeLine = 'const payload = "' + long + '"'
  const app = await chatProject(t, ({ p, ari, scout }) => {
    p.messages.push({
      id: 'hello',
      kind: 'message',
      from: ari.id,
      to: scout.id,
      text: 'Check',
      at: 7,
      state: 'received',
    })
    for (const worker of [ari, scout])
      worker.chat.push(
        { id: worker.id + '-request', role: 'user', text: 'Inspect ' + long, at: 1 },
        {
          id: worker.id + '-reply',
          role: 'agent',
          text: 'Review `payload` ' + long + '\n\n```ts\n' + codeLine + '\n```',
          at: 3,
        },
      )
  })
  if (!app) return
  const { page, button, errors, p } = app
  const file = {
    path: 'retry.ts',
    status: 'modified',
    additions: 1,
    deletions: 1,
    unstaged: true,
    staged: false,
  }
  const source = Array.from({ length: 400 }, (_, i) => (i === 389 ? codeLine : 'line ' + (i + 1))).join('\n')
  const diff = [
    'diff --git a/retry.ts b/retry.ts',
    '--- a/retry.ts',
    '+++ b/retry.ts',
    '@@ -390 +390 @@',
    '-const payload = ""',
    '+' + codeLine,
    '',
  ].join('\n')
  const checkoutId = 'q'.repeat(43)
  await page.route('**/api/action', (route) => {
    const { type } = route.request().postDataJSON()
    const result = {
      changes: { cwd: p.cwd, branch: p.branch, revision: 'a'.repeat(40), files: [file] },
      diff: { diff, truncated: false, binary: false },
      listFiles: { branch: p.branch, checkoutId, total: 1, truncated: false, files: [file] },
      readFile: { path: file.path, text: source, size: source.length, binary: false, truncated: false },
    }[type]
    if (!result) errors.push(type)
    return route.fulfill({ json: { result } })
  })
  const font = (locator) => locator.first().evaluate((el) => getComputedStyle(el).fontSize)
  const fits = async (locator) =>
    assert.ok(await locator.evaluate((el) => el.scrollWidth <= el.clientWidth + 1))
  const select = (locator) =>
    locator.evaluate((el) => window.getSelection().setBaseAndExtent(el.firstChild, 6, el.firstChild, 13))
  const key = (combo) => page.keyboard.press(combo)
  const narrow = () => page.setViewportSize({ width: 320, height: 680 })
  const wide = () => page.setViewportSize({ width: 1320, height: 820 })
  const changes = page.locator('.git-add .git-text')
  const map = page.locator('.team-map')
  await map.getByRole('button', { name: 'Open Ari conversation' }).click()
  assert.equal(await font(page.locator('.rd-chat-user')), '13px')
  assert.equal(await font(page.locator('.rd-chat pre code')), '12px')
  await key('Escape')
  await key('ControlOrMeta+Shift+d')
  assert.equal(await font(changes), '12.5px')
  await narrow()
  assert.equal(await font(changes), '12px')
  const gutter = await font(page.locator('.git-add .git-after'))
  await key('Escape')

  await key('ControlOrMeta+,')
  await button('Workspace').click()
  const chat = page.getByLabel('Chat text size')
  const code = page.getByLabel('Code text size')
  const preview = page.getByRole('group', { name: 'Text size preview' })
  await code.selectOption('larger')
  assert.equal(await font(preview.locator('code')), '16px')
  assert.equal(await font(preview.locator('span')), '13px')
  await chat.selectOption('larger')
  assert.equal(await font(preview.locator('span')), '17px')
  await fits(page.locator('.pref-content'))
  await page.getByLabel('Layout name').fill('Review text')
  await button('Save layout').click()
  await button('Reset workspace preferences').click()
  assert.equal(await chat.inputValue(), 'default')
  assert.equal(await code.inputValue(), 'default')
  await button('Restore layout Review text').click()
  await map.waitFor()
  // An older layout has no reading preferences. It must keep the currently
  // selected sizes. An invalid size must never turn into a CSS value.
  await page.evaluate(() => {
    const key = 'relay:workspace-layouts:v1'
    const [saved] = JSON.parse(localStorage.getItem(key))
    const legacy = structuredClone(saved)
    delete legacy.prefs.chatTextSize
    delete legacy.prefs.codeTextSize
    localStorage.setItem(
      key,
      JSON.stringify([
        saved,
        { ...legacy, id: 'old', name: 'Legacy' },
        { ...saved, id: 'bad', name: 'Corrupt', prefs: { ...saved.prefs, codeTextSize: '98px' } },
      ]),
    )
  })
  await key('ControlOrMeta+,')
  await button('Workspace').click()
  await button('Restore layout Legacy').waitFor()
  assert.equal(await button('Restore layout Corrupt').count(), 0)
  await button('Restore layout Legacy').click()
  await map.waitFor()
  await key('ControlOrMeta+Shift+d')
  assert.equal(await font(changes), '16px')
  assert.equal(await font(page.locator('.git-add .git-after')), gutter)
  await select(changes)
  await button('Ask agent').click()
  await page.getByText(/1 line · Choose an agent/).waitFor()
  await button('Ask agent').click()
  await key('Escape')

  await key('ControlOrMeta+Shift+e')
  await button(file.path).click()
  await button('Go to line').click()
  const go = page.getByRole('textbox', { name: 'Line or range' })
  await go.fill('389-390')
  await go.press('Enter')
  const target = button('Line 390')
  await target.and(page.locator(':focus')).waitFor()
  assert.equal(await target.getAttribute('aria-pressed'), 'true')
  assert.equal(await button('Line 389').getAttribute('aria-pressed'), 'true')
  assert.equal(await font(target), '11.5px')
  const line = page.locator('.files-line').filter({ has: target })
  assert.equal(await font(line.locator('code')), '16px')
  assert.equal(await line.locator('code').textContent(), codeLine)
  assert.equal((await line.boundingBox()).height, 23)
  assert.equal(await button('Line 1').count(), 0)
  await key('Escape')

  await wide()
  await map.getByRole('button', { name: 'Messages', exact: true }).click()
  await map.locator('.team-map-link').click()
  await button('Split chats').click()
  const split = page.getByRole('dialog', { name: 'Split chats' })
  const side = (name) => split.getByRole('region', { name: 'Chat with ' + name })
  for (const pane of [side('Ari'), side('Scout Park')]) {
    assert.equal(await font(pane.locator('.rd-chat-user')), '17px')
    assert.equal(await font(pane.locator('.rd-chat .rd-md p')), '17px')
    assert.equal(await font(pane.locator('.rd-chat .rd-name')), '12px')
    assert.equal(await font(pane.locator('.rd-chat .rd-md p code')), '16px')
    assert.equal(await font(pane.locator('.rd-chat pre code')), '16px')
    await fits(pane.locator('.rd-body'))
  }
  await narrow()
  await split.getByRole('group', { name: 'Choose chat' }).getByRole('button', { name: 'Ari' }).click()
  await fits(split)
  await fits(side('Ari').locator('.rd-body'))
  const reply = side('Ari')
    .locator('.rd-chat')
    .filter({ has: page.locator('pre') })
  const block = reply.locator('pre')
  assert.ok(await block.evaluate((el) => el.scrollWidth > el.clientWidth))
  await select(block.locator('code'))
  await reply.getByTitle('Quote reply').click()
  assert.equal(
    await page.getByRole('textbox', { name: 'Message Ari' }).inputValue(),
    '> Ari wrote\n> payload\n\n',
  )
  assert.deepEqual(errors, [])
})
