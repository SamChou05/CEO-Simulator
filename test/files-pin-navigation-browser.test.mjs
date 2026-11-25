// A slow local scope lookup can expose a chat mention before its exact file
// pin. Keep the default provisional, and never move a deliberate selection.
import assert from 'node:assert/strict'
import test from 'node:test'
import { createHash } from 'node:crypto'
import { chatProject } from './helpers/chat-project.mjs'

const folder = 'packages/dashboard/src/features/services'
const paths = Array.from({ length: 14 }, (_, i) => folder + '/ProductGateway-' + i + '.tsx')
const path = paths[0]
const citation = path + '#L103-L125'

async function setup(t) {
  const app = await chatProject(t, ({ ari }) => {
    ari.chat = [{ id: 'readme', text: 'See ' + path, role: 'user', at: 5 }]
  })
  if (!app) return
  const { page, p, errors } = app
  const scope = createHash('sha256')
    .update(JSON.stringify([p.id, false, p.cwd, '', p.cwd, p.branch, null]))
    .digest('hex')
  await page.evaluate(
    ({ scope, paths }) => {
      const files = paths.slice(0, 8)
      localStorage.setItem('relay:files:pins:v1:' + scope, JSON.stringify(files))
      localStorage.setItem(
        'relay:files:lines:v1:' + scope,
        JSON.stringify(
          files.map((path, i) => ({
            path,
            start: i + 103,
            end: i + 125,
            hash: 'a'.repeat(64),
          })),
        ),
      )
      sessionStorage.setItem('relay:files:recent:v1:' + scope, JSON.stringify(paths.slice(8)))
    },
    { scope, paths },
  )
  t.after(() => assert.deepEqual(errors, []))
  return app
}

test('slow pin lookup waits to rank a pasted path, retaining explicit keyboard and pointer choices', async (t) => {
  const app = await setup(t)
  if (!app) return
  const { page, actions } = app
  await page.evaluate(() => {
    const digest = crypto.subtle.digest.bind(crypto.subtle)
    window.pausePins = () => {
      window.hold = new Promise((resolve) => {
        window.resume = resolve
      })
    }
    crypto.subtle.digest = async (...args) => {
      await window.hold
      return digest(...args)
    }
  })
  const search = page.getByRole('combobox', { name: 'Search workspace' })
  const mentioned = page.getByRole('option', { name: /Ari · Chat/ })
  const file = page.getByRole('option', { name: /Pinned file$/ })
  const selected = page.locator('[aria-selected="true"]')
  for (const mode of ['default', 'keyboard', 'pointer', 'failure']) {
    await page.evaluate(() => window.pausePins())
    await page.keyboard.press('ControlOrMeta+k')
    await search.fill(path)
    await mentioned.waitFor()
    assert.equal(await search.getAttribute('aria-activedescendant'), null)
    await search.press('Enter')
    await search.waitFor()
    if (mode === 'keyboard') await search.press('ArrowDown')
    if (mode === 'pointer') {
      await search.hover()
      await mentioned.hover()
    }
    if (mode === 'keyboard' || mode === 'pointer') await mentioned.and(selected).waitFor()
    if (mode === 'failure') {
      await page.evaluate(() => window.resume(Promise.reject(new Error('Digest unavailable'))))
      await mentioned.and(selected).waitFor()
      assert.equal(await file.count(), 0)
    } else {
      await page.evaluate(() => window.resume())
      await file.waitFor()
      await (mode === 'default' ? file : mentioned).and(selected).waitFor()
    }
    await search.press('Escape')
  }
  assert.deepEqual(actions, [])
})

test('long pin labels retain range, folder and checkout, and many pins are grouped at narrow widths', async (t) => {
  const app = await setup(t)
  if (!app) return
  const { page, actions, button } = app
  const reads = []
  await page.route('**/api/action', (route) => {
    const action = route.request().postDataJSON()
    if (action.type !== 'listFiles') return route.fallback()
    reads.push(action)
    const files = paths.map((path) => ({ path }))
    return route.fulfill({
      json: {
        result: { files, total: files.length, truncated: false, branch: 'main', checkoutId: 'a'.repeat(43) },
      },
    })
  })
  await page.keyboard.press('ControlOrMeta+k')
  const search = page.getByRole('combobox', { name: 'Search workspace' })
  await search.fill(citation)
  const option = page.getByRole('option', {
    name: citation + ' · Shared checkout · main · Garden · Pinned lines',
    exact: true,
  })
  await option.waitFor()
  assert.equal(await option.getByTitle(citation).count(), 1)
  await option.getByText(folder, { exact: true }).waitFor()
  for (const width of [1366, 390, 320]) {
    await page.setViewportSize({ width, height: 750 })
    const name = option.getByText('ProductGateway-0.tsx', { exact: true })
    const range = option.getByText('#L103-L125', { exact: true })
    for (const text of [name, range]) {
      await text.waitFor()
      assert.ok(await text.evaluate((el) => el.clientWidth >= el.scrollWidth - 1))
    }
    const right = await range.boundingBox()
    assert.ok(right.x + right.width <= width)
  }
  await search.press('Escape')
  await page.keyboard.press('ControlOrMeta+Shift+e')
  const shortcuts = page.getByRole('group', { name: 'File shortcuts' })
  await shortcuts.waitFor()
  assert.ok(await shortcuts.evaluate((el) => el.scrollWidth <= el.clientWidth + 1))
  await button('Pinned files (8)').focus()
  await page.keyboard.press('Tab')
  await page.keyboard.press('Enter')
  await button('Open pinned lines ' + citation).waitFor()
  assert.equal(await button('Pinned lines (8)').getAttribute('aria-pressed'), 'true')
  await button('Unpin lines ' + citation).click()
  await button('Pinned lines (7)').waitFor()
  await button('Recent files (6)').click()
  await button('Open recent file ' + paths[8]).waitFor()
  await button('Pinned files (8)').click()
  await button('Open pinned file ' + path).waitFor()
  assert.equal(reads.length, 1)
  assert.deepEqual(actions, [])
})
