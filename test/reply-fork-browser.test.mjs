import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { chromium } from 'playwright'

const first = {
  id: 'reply-one',
  role: 'agent',
  completedReply: true,
  text: '  Selected checkpoint 🧭\r\n' + 'exact  text '.repeat(128) + '  ',
  at: 1000,
}
const later = { ...first, id: 'reply-two', text: 'Later conclusion', at: 2000 }
const source = {
  id: 'ari',
  name: 'Ari',
  role: 'Reviewer',
  skin: 0,
  codex: 'imported-thread',
  imported: true,
  managedDelegation: false,
  chat: [first, later],
}
const point = (row) => ({
  item: row.id,
  digest: createHash('sha256').update(JSON.stringify(row.text)).digest('hex'),
})
const busy = { run: { key: 'attempt', turn: 'in-progress' } }

async function delayNextDigest(page) {
  await page.evaluate(() => {
    const digest = crypto.subtle.digest.bind(crypto.subtle)
    crypto.subtle.digest = (...args) => {
      crypto.subtle.digest = digest
      return new Promise((resolve) => {
        window.releaseDigest = async () => {
          delete window.releaseDigest
          resolve(await digest(...args))
        }
      })
    }
  })
}

// Keep the real panel stack, request keys and snapshot refresh. Only the
// transport is simulated. A rejected request must leave the draft in place.
async function workspace(t, browser, output, mobile = false) {
  const page = await browser.newPage({
    offline: true,
    hasTouch: mobile,
    isMobile: mobile,
    viewport: mobile ? { width: 390, height: 844 } : { width: 1366, height: 768 },
  })
  page.setDefaultTimeout(5000)
  const errors = []
  page.on('pageerror', (e) => errors.push(e.message))
  t.after(async () => {
    await page.close()
    assert.deepEqual(errors, [])
  })
  const project = {
    id: 'catalog',
    cwd: '/fixture',
    branch: 'main',
    tasks: [],
    events: [],
    messages: [],
    issues: [],
    notes: [],
    brief: { goals: '', constraints: '', conventions: '' },
  }
  const snapshot = { online: true, signedIn: true, projects: [project] }
  const actions = []
  let accept = false
  const home = 'https://relay.invalid/'
  await page.route('**/*', (route) => {
    const url = route.request().url()
    if (url === home)
      return route.fulfill({
        contentType: 'text/html',
        body: `<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1">
          <style>${output('.css')}</style><div id="root"></div><script src="/app.js"></script>`,
      })
    if (url === home + 'app.js') return route.fulfill({ contentType: 'text/javascript', body: output('.js') })
    if (url === home + 'relay.svg') return route.fulfill({ status: 204 })
    if (url === home + 'api/state') return route.fulfill({ json: snapshot })
    const action = url === home + 'api/action' && route.request().postDataJSON()
    if (action?.type !== 'worker') {
      errors.push(action || url)
      return route.abort()
    }
    actions.push(action)
    if (!accept) return route.fulfill({ status: 409, json: { error: 'Unverified fork ' + actions.length } })
    // A fork can have the very same reply ID as the source. Put it first.
    project.workers.unshift({
      ...source,
      id: 'fork',
      name: action.name,
      codex: 'fork-thread',
      chat: [first],
      forkPoint: { worker: source.id, turn: 'turn-one', at: 1800, ...point(first) },
    })
    return route.fulfill({ json: { result: 'fork' } })
  })
  await page.addInitScript(() => {
    window.EventSource = class {
      constructor() {
        window.publish = (data) => this.onmessage({ data: JSON.stringify(data) })
      }
      close() {}
    }
  })
  const dialog = page.getByRole('dialog')
  const button = (name) => dialog.getByRole('button', { name, exact: true })
  const submit = dialog.locator('.rd-foot button[type=submit]')
  const forks = dialog.locator('.rd-chat').getByRole('button', { name: 'Fork from this reply' })
  let version = 0
  const show = async (worker = source, demo = false, other) => {
    project.name = 'Catalog ' + ++version
    project.demo = demo
    project.workers = [project.workers?.find((w) => w.id === 'fork'), worker, other].filter(Boolean)
    await page.evaluate((s) => window.publish(s), snapshot)
    await page.locator('header').getByText(project.name, { exact: true }).waitFor({ state: 'attached' })
  }
  const open = async (name) => {
    await page.waitForFunction(() => !!window.publish)
    await show()
    await page.keyboard.press('ControlOrMeta+k')
    await page.getByRole('combobox', { name: 'Search workspace' }).fill(name)
    await page
      .getByRole('option', { name: new RegExp(name) })
      .first()
      .click()
    await dialog.getByRole('heading', { name, exact: true }).waitFor()
  }
  const choose = async (index = 0) => {
    if (mobile) await forks.nth(index).tap()
    else await forks.nth(index).click()
    await dialog.locator('.rd-foot button[type=submit]:enabled').waitFor()
    assert.equal(await submit.innerText(), 'Fork thread')
  }
  const reject = async (doubleSubmit = false) => {
    const next = actions.length + 1
    if (doubleSubmit)
      await submit.evaluate((button) => {
        button.form.requestSubmit()
        button.form.requestSubmit()
      })
    else await submit.click()
    await page.getByText('Unverified fork ' + next, { exact: true }).waitFor()
    assert.equal(actions.length, next)
    return actions.at(-1)
  }
  await page.goto(home)
  await open(source.name)
  const allowFork = () => {
    accept = true
  }
  return { page, dialog, submit, button, forks, actions, show, open, choose, reject, allowFork }
}

test('fork a thread through a completed reply', async (t) => {
  let browser
  try {
    browser = await chromium.launch()
  } catch (error) {
    if (!error.message.includes("Executable doesn't exist")) throw error
    return t.skip('Install Playwright Chromium for reply fork tests')
  }
  t.after(() => browser.close())
  const { outputFiles } = await build({
    absWorkingDir: fileURLToPath(new URL('..', import.meta.url)),
    entryPoints: ['src/main.tsx'],
    loader: { '.woff2': 'empty' },
    jsx: 'automatic',
    bundle: true,
    write: false,
    outdir: 'memory',
  })
  const output = (ext) => outputFiles.find((file) => file.path.endsWith(ext)).text

  await t.test('only unique final replies qualify and full fork stays separate', async (t) => {
    const { show, forks, button, reject } = await workspace(t, browser, output)
    assert.equal(await forks.count(), 2)
    for (const fields of [busy, { archived: true }, { codex: undefined }]) {
      await show({ ...source, ...fields })
      assert.equal(await forks.count(), 0)
    }
    await show(source, true)
    assert.equal(await forks.count(), 0)
    await show(source, false, { ...source, id: 'same-binding', name: 'Other' })
    assert.equal(await forks.count(), 0)
    const chat = [
      first,
      { ...later, id: 'plan', planningReply: true },
      { ...later, id: 'partial', completedReply: false },
      { ...later, id: 'legacy', completedReply: undefined },
      { ...later, id: 'input', role: 'user' },
      later,
      { ...later, text: 'Duplicated ID' },
    ]
    await show({ ...source, chat })
    assert.equal(await forks.count(), 1)
    await button('Thread options').click()
    await button('Fork thread').click()
    const action = await reject()
    assert.equal(action.fork, source.id)
    assert.ok(!('forkPoint' in action))
  })

  await t.test('a stale selection cannot submit, even via the form handler', async (t) => {
    const { show, choose, button, submit, dialog, actions } = await workspace(t, browser, output)
    const blocked = async () => {
      assert.ok(await submit.isDisabled())
      await submit.evaluate((node) => {
        node.form.noValidate = true
        node.form.requestSubmit()
      })
    }
    for (const fields of [
      { chat: [{ ...first, text: 'Different checkpoint' }, later] },
      { chat: [later] },
      { chat: [first, { ...first, role: 'user' }] },
      { chat: [{ ...first, planningReply: true }] },
      { archived: true },
      busy,
      { codex: undefined },
      { codex: 'another-thread' },
      { cwd: '/fixture/other' },
      { branch: 'another-branch' },
      null,
    ]) {
      await choose()
      const excerpt = dialog.getByRole('region', { name: 'Selected reply' })
      const frozen = await excerpt.textContent()
      assert.match(frozen, /Selected checkpoint/)
      assert.ok(await submit.isEnabled())
      await show(fields && { ...source, ...fields })
      assert.ok(await excerpt.isVisible())
      assert.equal(await excerpt.textContent(), frozen)
      await dialog
        .getByRole('alert')
        .filter({ hasText: /Source changed/ })
        .waitFor()
      assert.doesNotMatch(await dialog.innerText(), /Different checkpoint|Later conclusion/)
      await blocked()
      // Restoring the old snapshot cannot silently reauthorize this draft.
      await show()
      await blocked()
      await button('Back').click()
    }
    assert.deepEqual(actions, [])
  })

  await t.test('Back restores a submitted profile only for the same binding and checkout', async (t) => {
    const { choose, reject, show, button, dialog } = await workspace(t, browser, output)
    const name = dialog.getByLabel('Agent name')
    await choose()
    await name.fill('Nova')
    const original = await reject(true)
    await button('Back').click()
    // The roster can grow before a retry, including after a lost response.
    const added = { ...source, id: 'new', codex: 'other', name: 'Nova' }
    await show(source, false, added)
    await choose()
    assert.deepEqual(await reject(), original)
    let previous = original
    for (const update of [{ codex: 'replacement' }, { codex: 'replacement', cwd: '/other' }]) {
      await button('Back').click()
      await show({ ...source, ...update })
      await choose()
      assert.equal(await name.inputValue(), 'Ari fork')
      await name.fill('Nova')
      const next = await reject()
      assert.notEqual(next.key, previous.key)
      assert.deepEqual({ ...next, key: previous.key }, previous)
      previous = next
    }
  })

  await t.test(
    'phone retries survive Back and source navigation verifies the reply after reload',
    async (t) => {
      const ui = await workspace(t, browser, output, true)
      const { page, dialog, button, choose, reject, submit, actions, show } = ui
      await choose()
      const original = await reject()
      assert.equal(original.fork, source.id)
      assert.ok(original.key)
      assert.deepEqual(original.forkPoint, point(first))
      assert.doesNotMatch(JSON.stringify(original), /Selected checkpoint|Later conclusion/)
      assert.deepEqual(await reject(), original)
      await button('Back').click()
      await choose()
      assert.deepEqual(await reject(), original)
      await button('Back').click()
      await choose(1)
      const other = await reject()
      assert.notEqual(other.key, original.key)
      assert.deepEqual(other.forkPoint, point(later))
      await button('Back').click()
      await choose()
      const beforeRename = await reject()
      await dialog.getByLabel('Agent name').fill('Nova')
      ui.allowFork()
      await submit.click()
      const view = button('View source reply')
      await view.waitFor()
      assert.equal(actions.length, 6)
      assert.notEqual(actions.at(-1).key, beforeRename.key)
      assert.deepEqual(actions.at(-1).forkPoint, point(first))
      const saved = await page.evaluate(() => JSON.stringify([localStorage, sessionStorage]))
      assert.doesNotMatch(saved, /Selected checkpoint|Later conclusion/)
      await page.reload()
      await ui.open('Nova')
      const earlier = Array.from({ length: 24 }, (_, at) => ({
        id: 'old-' + at,
        role: 'user',
        at,
        text: 'Earlier ' + at,
      }))
      await show({ ...source, chat: [...earlier, first, later] })
      await delayNextDigest(page)
      await view.click()
      await dialog.getByRole('heading', { name: source.name, exact: true }).waitFor()
      await page.waitForFunction(() => !!window.releaseDigest)
      const highlighted = dialog.locator('.rd-chat.rd-highlight')
      assert.equal(await highlighted.count(), 0)
      // If verification finishes behind another panel, Back still reveals the exact reply.
      await button('Thread options').click()
      await button('Edit agent').click()
      await page.evaluate(() => window.releaseDigest())
      await page.locator('.rd-chat.rd-highlight').waitFor({ state: 'attached' })
      await button('Back').click()
      await highlighted.waitFor()
      assert.match(await highlighted.innerText(), /Selected checkpoint/)
      assert.ok(
        await highlighted.evaluate((row) => {
          const body = row.closest('.rd-body').getBoundingClientRect()
          const top = row.getBoundingClientRect().top
          return top >= body.top - 1 && top < body.bottom
        }),
      )
      // Same item, same visible excerpt, different exact text. The fork's
      // own inherited copy still matches but is never an alternate source.
      const changed = { ...source, chat: [{ ...first, text: first.text + '!' }, later] }
      await show(changed)
      assert.equal(await highlighted.count(), 0)
      await button('Back').click()
      const mismatch = dialog.getByText('Source reply changed')
      await mismatch.waitFor()
      assert.equal(await view.count(), 0)
      // A late hash of the valid source cannot restore a stale jump.
      await delayNextDigest(page)
      await show()
      await page.waitForFunction(() => !!window.releaseDigest)
      await dialog.getByText(/Checking source reply/).waitFor()
      assert.equal(await view.count(), 0)
      await show(changed)
      await mismatch.waitFor()
      await page.evaluate(() => window.releaseDigest())
      await show(changed)
      assert.ok(await mismatch.isVisible())
      assert.equal(await view.count(), 0)
      await show(null)
      await dialog.getByText('Source reply unavailable').waitFor()
      assert.equal(await view.count(), 0)
      assert.equal(actions.length, 6)
    },
  )
})
