import assert from 'node:assert/strict'
import test from 'node:test'
import { project, workspace } from './helpers/thread-workspace.mjs'

async function setup(t) {
  const page = await workspace(t)
  if (!page) return
  const a = project('Atlas'),
    b = project('Harbor')
  a.workers[0].chat[0].completedReply = true
  a.workers[0].chat.unshift({ id: 'ask', text: 'Check this patch for regressions.', role: 'user', at: 10 })
  const publish = async () => {
    await page.waitForFunction(() => !!window.publish)
    await page.evaluate((data) => window.publish(data), [a, b])
    await page.locator('header h1').waitFor()
  }
  await publish()
  const input = page.getByRole('textbox', { name: 'Message Morgan', exact: true })
  const button = (name, scope = page) => scope.getByRole('button', { name, exact: true })
  const dialog = page.locator('dialog.sp-dialog')
  const click = (name) => button(name, dialog).click()
  const name = dialog.getByLabel('Slash command', { exact: true })
  const body = dialog.getByLabel('Prompt', { exact: true })
  async function save(command, value) {
    await name.fill(command)
    if (value !== undefined) await body.fill(value)
    await click('Save prompt')
    await dialog
      .getByText('Saved /' + command.replace(/^\//, '').toLowerCase() + '.', { exact: true })
      .waitFor()
  }
  async function open(repo) {
    await button('Threads').click()
    await page.locator('.st-open').filter({ hasText: repo }).click()
    await input.waitFor()
  }
  return { page, publish, input, button, click, dialog, name, body, save, open, a, b }
}

test('paste a personal command outside chat, use it in another project and manage it on a narrow screen', async (t) => {
  const ui = await setup(t)
  if (!ui) return
  const { page, button, click, save, dialog, input, name, body, open, publish } = ui
  const review =
    'Check the diff.\n\n1. Identify bugs.\n2. Give file and line numbers.\n\n`<script>bad()</script>`'
  await button('Saved prompts').click()
  await click('New prompt')
  await save('/Code-Review', review)
  await click('New prompt')
  await body.fill('Another prompt')
  await name.fill('task')
  assert.ok(await button('Save prompt', dialog).isDisabled())
  await name.fill('Code-review')
  await click('Save prompt')
  await dialog.getByText(/already saved/).waitFor()
  await save('cleanup', 'Remove unused imports.')
  await click('Favorite /code-review')
  await page.reload()
  await publish()
  await open('Harbor')
  await input.fill('/')
  const selected = page
    .getByRole('listbox', { name: 'Thread commands' })
    .getByRole('option', { selected: true })
  assert.match(await selected.innerText(), /code-review/)
  await input.fill('/code-rev')
  await input.press('Enter')
  assert.equal(await input.inputValue(), review)
  assert.equal(await input.evaluate((el) => document.activeElement === el), true)
  await input.fill('/cleanup')
  await input.press('Escape')
  assert.equal(await input.inputValue(), '/cleanup')
  assert.equal(await page.getByRole('listbox', { name: 'Thread commands' }).count(), 0)
  await input.fill('/prompts')
  await input.press('Enter')
  await dialog.getByLabel('Search saved prompts').fill('unused')
  assert.equal(await button('Edit /code-review', dialog).count(), 0)
  await click('Edit /cleanup')
  await save('cleanup-v2', 'Clean up the current file.')
  await page.setViewportSize({ width: 320, height: 635 })
  await click('Edit /cleanup-v2')
  assert.equal(await body.inputValue(), 'Clean up the current file.')
  assert.ok(await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth + 1))
  await click('Cancel')
  await click('Delete /cleanup-v2')
  await click('Delete')
  assert.equal(await button('Edit /cleanup-v2', dialog).count(), 0)
  await click('Close saved prompts')
  assert.equal(await input.inputValue(), '/prompts')
})

test('custom fields preview repeated values, preserve queue placement and never invoke nested commands', async (t) => {
  const ui = await setup(t)
  if (!ui) return
  const { page, button, click, save, dialog, input, open, a, publish } = ui
  a.workers[0].run = { key: 'run', turn: 't1' }
  await publish()
  await open('Atlas')
  await button('Queue last').click()
  const title = '/ask {{name}}: Review {{part}}. Thanks {{name}}!'
  await input.fill(title)
  await button('Save prompt').click()
  await save('review', undefined)
  await click('Close saved prompts')
  assert.equal(await input.inputValue(), title)
  await input.fill('/review Sam')
  await input.press('Enter')
  assert.equal(await dialog.getByLabel('name', { exact: true }).inputValue(), 'Sam')
  assert.ok(await button('Insert into chat', dialog).isDisabled())
  await dialog.getByLabel('part', { exact: true }).fill('src/$&')
  await dialog.locator('pre').getByText('/ask Sam: Review src/$&. Thanks Sam!').waitFor()
  await click('Insert into chat')
  assert.equal(await input.inputValue(), '/ask Sam: Review src/$&. Thanks Sam!')
  assert.equal(await button('Queue last').getAttribute('aria-pressed'), 'true')
  assert.equal(await page.getByRole('listbox').count(), 0)
  await page.reload()
  await publish()
  await open('Atlas')
  assert.equal(await input.inputValue(), '/ask Sam: Review src/$&. Thanks Sam!')
  assert.equal(await page.getByRole('listbox').count(), 0)
})

test('save from history and annotate an exact selected reply into the existing draft', async (t) => {
  const ui = await setup(t)
  if (!ui) return
  const { page, button, click, save, dialog, input, body, open } = ui
  await open('Atlas')
  await input.fill('Current idea')
  await button('Save as prompt').click()
  assert.equal(await body.inputValue(), 'Check this patch for regressions.')
  await save('regression')
  await click('Close saved prompts')
  await page.getByText('Private reply for Atlas', { exact: true }).evaluate((el) => {
    const r = document.createRange()
    r.setStart(el.firstChild, 8)
    r.setEnd(el.firstChild, 13)
    window.getSelection().removeAllRanges()
    window.getSelection().addRange(r)
  })
  await button('Annotate reply').click()
  assert.equal(await dialog.locator('pre').innerText(), 'reply')
  await dialog.getByRole('combobox').selectOption({ label: '/regression' })
  await click('Add to draft')
  assert.equal(
    await input.inputValue(),
    'Current idea\n\n> Morgan wrote\n> reply\n\nCheck this patch for regressions.',
  )
})

test('replacing a command or editing a draft elsewhere cannot redirect an insertion', async (t) => {
  const ui = await setup(t)
  if (!ui) return
  const { page, button, click, save, input, dialog, open } = ui
  await button('Saved prompts').click()
  await click('New prompt')
  await save('review', 'Original')
  await click('Close saved prompts')
  await open('Atlas')
  await input.fill('/review')
  await page.getByRole('option', { name: /Original/ }).waitFor()
  await page.evaluate(() => {
    const key = 'relay:prompts:v1'
    const rows = JSON.parse(localStorage.getItem(key))
    rows[0].body = 'Replacement'
    localStorage.setItem(key, JSON.stringify(rows))
  })
  await input.press('Enter')
  await dialog.getByText(/command changed/).waitFor()
  assert.equal(await input.inputValue(), '/review')
  await dialog.getByText('Replacement').click()
  await page.evaluate(() => localStorage.setItem('relay:draft:atlas:qa', 'Newer draft'))
  await click('Insert into chat')
  await dialog.getByText(/draft changed/).waitFor()
  assert.equal(await page.evaluate(() => localStorage.getItem('relay:draft:atlas:qa')), 'Newer draft')
})

test('Quick Open can save pasted templates literally, with optional trailing context', async (t) => {
  const ui = await setup(t)
  if (!ui) return
  const { page, input, button, dialog, click, save, body, open } = ui
  await page.keyboard.press('Control+k')
  await page.getByRole('combobox', { name: 'Search workspace' }).fill('Saved prompts')
  await page.getByRole('option', { name: /Saved prompts/ }).click()
  await click('New prompt')
  const original = 'Check every {{placeholder}} in the HTML.'
  await body.fill(original)
  await dialog.getByRole('checkbox').uncheck()
  await click('Cancel')
  await click('Keep editing')
  assert.equal(await body.inputValue(), original)
  await save('check-html')
  await click('Close saved prompts')
  await open('Atlas')
  await input.fill('/check-html pages/index.html')
  await input.press('Enter')
  assert.equal(await input.inputValue(), original + '\n\npages/index.html')
  assert.ok(await button('Send').isEnabled())
})

test('a changed command cannot be overwritten from an old edit form', async (t) => {
  const ui = await setup(t)
  if (!ui) return
  const { page, button, click, body, save, dialog } = ui
  await button('Saved prompts').click()
  await click('New prompt')
  await save('test-one', 'First edit')
  await click('Edit /test-one')
  await body.fill('In progress')
  await page.evaluate(() => {
    const key = 'relay:prompts:v1'
    const entries = JSON.parse(localStorage.getItem(key))
    entries[0].body = 'Saved in the other tab'
    localStorage.setItem(key, JSON.stringify(entries))
  })
  await click('Save prompt')
  await dialog.getByText(/changed elsewhere/).waitFor()
  assert.equal(await body.inputValue(), 'In progress')
  assert.equal(
    await page.evaluate(() => JSON.parse(localStorage.getItem('relay:prompts:v1'))[0].body),
    'Saved in the other tab',
  )
})

test('/ui opens a workspace design in chat and an existing saved /ui command takes priority', async (t) => {
  const ui = await setup(t)
  if (!ui) return
  const { open, page, button, input } = ui
  await open('Atlas')
  const design = {
    name: 'Notebook',
    summary: 'Ivory paper and a project label',
    rules: [{ target: 'transcript', css: 'background:#fffaf0' }],
    panels: [{ location: 'chat', css: '', items: [{ kind: 'project', label: 'Notes for', css: '' }] }],
  }
  let posts = 0
  await page.route('**/api/workspace-design', (route) => {
    posts++
    return route.fulfill({ json: { design } })
  })
  await input.fill('/ui Make my chat look like a notebook')
  await input.press('Enter')
  const prompt = page.getByRole('textbox', { name: 'Describe your workspace' })
  assert.equal(await prompt.inputValue(), 'Make my chat look like a notebook')
  assert.equal(posts, 0)
  await button('Generate with Codex').click()
  await button('View workspace').click()
  await input.waitFor()
  const panel = page.locator('.design-slot[data-location=chat]')
  await panel.getByText('Atlas').waitFor()
  assert.equal(
    await page
      .locator('.panel-thread .rd-body')
      .first()
      .evaluate((el) => getComputedStyle(el).backgroundColor),
    'rgb(255, 250, 240)',
  )
  await button('Keep design').click()
  await page.evaluate(() =>
    localStorage.setItem(
      'relay:prompts:v1',
      JSON.stringify([{ name: 'ui', id: 'custom', body: 'Inspect my UI', fields: false, favorite: false }]),
    ),
  )
  await input.fill('/ui for mobile')
  await input.press('Enter')
  assert.equal(await input.inputValue(), 'Inspect my UI\n\nfor mobile')
  assert.equal(posts, 1)
})
