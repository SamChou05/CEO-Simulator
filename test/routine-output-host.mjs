// Offline desktop Chromium, real downloads, and a disposable production Relay host.
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { chromium } from 'playwright'
import { relayServer } from './helpers/relay-server.mjs'

const first = {
  title: 'Release bulletin',
  input: 'Private Canary list for Engineering',
  output: '  # Release 1\n\nBoreal rollout — café 🧭\n<em>literal Markdown input</em>\n\n',
  term: 'Boreal rollout',
}
const second = {
  title: first.title,
  input: 'Private approval reference Z13',
  output: '# Release 2\n\nHarbor migration — résumé\n  Preserve leading and trailing spaces.  \n',
  term: 'Harbor migration',
}
const third = {
  title: 'Platform changelog',
  input: 'Private internal patch owner',
  output: '# Patch release\n\nUpdated keyboard navigation.\n',
}
const unrelated = {
  title: 'Unfinished launch draft',
  input: 'Private customer roster Delta',
  output: '  # Unfinished launch\n\nSeparate orchard note 🌱\n  Leave this text alone.  \n',
  term: 'Separate orchard note',
}

const button = (root, name) => root.getByRole('button', { name, exact: typeof name === 'string' })
const click = (root, name) => button(root, name).click()
const field = (root, name) => root.getByRole('textbox', { name, exact: true })
const region = (root, name) => root.getByRole('region', { name, exact: true })
const dialog = (root, name) => root.getByRole('dialog', { name, exact: true })
const history = (page) => region(page, 'History')
const find = (page) => history(page).getByRole('searchbox', { name: 'Search history', exact: true })
const rows = (page) => button(history(page), /^Open /)
const saveDialog = (page) => dialog(page, 'Save a copy')
const format = (page) => saveDialog(page).getByRole('combobox', { name: 'Format', exact: true })

async function fixture(t) {
  const relay = relayServer('routine-output', { built: !process.argv.includes('--dev') })
  const profile = await mkdtemp(join(tmpdir(), 'relay-routine-output-'))
  let context
  t.after(async () => {
    try {
      await relay.cleanup(context)
    } finally {
      await rm(profile, { recursive: true, force: true, maxRetries: 3 })
    }
  })
  const url = await relay.start()
  const requests = []
  const mutations = []
  const downloads = []
  const errors = []

  async function launch(initial = false) {
    context = await chromium.launchPersistentContext(profile, {
      viewport: { width: 1320, height: 900 },
      acceptDownloads: true,
    })
    context.setDefaultTimeout(12000)
    for (const path of ['/api/desks/routine-assist', '/api/workspace-design']) {
      await context.route(url + path, (route) => {
        requests.push(route.request().postDataJSON())
        return route.abort()
      })
    }
    context.on('request', (request) => {
      if (request.method() !== 'POST' || request.url() !== url + '/api/desks/routines') return
      const body = request.postDataJSON()
      if (body.action !== 'inspect') mutations.push(body.action)
    })
    const page = context.pages()[0] ?? (await context.newPage())
    page.on('pageerror', (error) => errors.push(error.message))
    page.on('download', (download) => downloads.push(download.suggestedFilename()))
    await page.goto(url + (initial ? '/#start' : '/'))
    if (initial) await field(page, 'Message Relay').waitFor()
    return page
  }

  async function restart() {
    await context.close()
    context = undefined
    await relay.stop()
    assert.equal(await relay.start(), url)
    return launch()
  }

  return { page: await launch(true), restart, requests, mutations, downloads, errors }
}

async function writeEntry(page, entry) {
  await field(page, 'Version and audience').fill(entry.input)
  await field(page, 'Entry title').fill(entry.title)
  await field(page, 'Output').fill(entry.output)
}

async function assertCurrentEntry(page, entry) {
  assert.equal(await field(page, 'Version and audience').inputValue(), entry.input)
  assert.equal(await field(page, 'Entry title').inputValue(), entry.title)
  assert.equal(await field(page, 'Output').inputValue(), entry.output)
}

async function selectHistoryCopy(page, entry) {
  await find(page).fill(entry.term)
  await button(history(page), `Open ${entry.title}`).waitFor()
  assert.equal(await rows(page).count(), 1)
  await click(history(page), `Save a copy of ${entry.title}`)
  assert.equal(await saveDialog(page).locator('pre').textContent(), entry.output)
}

async function downloadCopy(page, name, ext, text) {
  const panel = saveDialog(page)
  assert.equal(await panel.locator('pre').textContent(), text)
  await field(panel, 'File name').fill(name)
  assert.equal(await format(page).inputValue(), '.md')
  if (ext === '.txt') await format(page).selectOption(ext)
  const [download] = await Promise.all([page.waitForEvent('download'), click(panel, 'Save copy')])
  assert.equal(download.suggestedFilename(), name + ext)
  assert.deepEqual(await readFile(await download.path()), Buffer.from(text, 'utf8'))
  await panel.waitFor({ state: 'hidden' })
}

test('routine history search and file copies leave the workbench and saved entries intact', async (t) => {
  const { page, restart, requests, mutations, downloads, errors } = await fixture(t)
  await click(page, 'Writing routine')
  await click(page, /^Release notes/)
  await click(page, 'Create workspace')
  for (const [index, entry] of [first, second, third].entries()) {
    await writeEntry(page, entry)
    await click(page, 'Save entry')
    await rows(page).nth(index).waitFor()
    await click(page, 'Clear for next')
  }
  await writeEntry(page, unrelated)

  await field(page, 'Output').focus()
  await page.keyboard.press('ControlOrMeta+f')
  await find(page).waitFor()
  assert.equal(await find(page).evaluate((input) => input === document.activeElement), true)
  await find(page).fill(first.title.toUpperCase())
  await button(history(page), `Open ${third.title}`).waitFor({ state: 'hidden' })
  assert.equal(await button(history(page), `Open ${first.title}`).count(), 2)
  await find(page).press('Escape')
  assert.equal(await find(page).inputValue(), '')
  await rows(page).nth(2).waitFor()
  assert.equal(await rows(page).count(), 3)
  for (const query of [first.input, second.input, unrelated.term]) {
    await find(page).fill(query)
    await rows(page).first().waitFor({ state: 'hidden' })
    assert.equal(await rows(page).count(), 0)
  }

  await selectHistoryCopy(page, first)
  await downloadCopy(page, 'boreal-release', '.md', first.output)
  await assertCurrentEntry(page, unrelated)
  assert.deepEqual(mutations, ['create', 'save', 'save', 'save'])

  await field(page, 'Output').focus()
  await page.keyboard.press('ControlOrMeta+s')
  const currentCopy = saveDialog(page)
  await currentCopy.waitFor()
  assert.equal(await currentCopy.locator('pre').textContent(), unrelated.output)
  await field(currentCopy, 'File name').fill('cancelled-output')
  await click(currentCopy, 'Cancel')
  await currentCopy.waitFor({ state: 'hidden' })
  assert.deepEqual(downloads, ['boreal-release.md'])
  await assertCurrentEntry(page, unrelated)

  const reopened = await restart()
  await rows(reopened).nth(2).waitFor()
  const drafts = region(reopened, 'Draft recovery')
  const unrelatedDraft = button(drafts, `Review draft: ${unrelated.title}`)
  await unrelatedDraft.waitFor()
  assert.equal(await button(drafts, /^Review draft:/).count(), 1)
  await unrelatedDraft.click()
  await click(dialog(reopened, 'Review browser draft'), 'Reopen draft')
  await assertCurrentEntry(reopened, unrelated)
  await selectHistoryCopy(reopened, second)
  await downloadCopy(reopened, 'harbor-release', '.txt', second.output)
  await assertCurrentEntry(reopened, unrelated)

  await reopened.evaluate(() => {
    window.webkit = {
      messageHandlers: {
        saveDraft: {
          postMessage(copy) {
            window.nativeCopyAttempt = copy
            return Promise.reject(new Error('Test save failure'))
          },
        },
      },
    }
  })
  await click(reopened, 'Save a copy')
  const failed = saveDialog(reopened)
  await field(failed, 'File name').fill('current-output')
  await click(failed, 'Save copy')
  await failed.getByRole('alert').filter({ hasText: 'Could not save a copy.' }).waitFor()
  assert.deepEqual(await reopened.evaluate(() => window.nativeCopyAttempt), {
    name: 'current-output.md',
    text: unrelated.output,
  })
  assert.equal(await failed.locator('pre').textContent(), unrelated.output)
  assert.deepEqual(downloads, ['boreal-release.md', 'harbor-release.txt'])
  await click(failed, 'Cancel')
  await failed.waitFor({ state: 'hidden' })
  await assertCurrentEntry(reopened, unrelated)

  await reopened.evaluate(() => delete window.webkit)
  await click(reopened, 'Save a copy')
  await downloadCopy(reopened, 'current-output', '.md', unrelated.output)
  await assertCurrentEntry(reopened, unrelated)
  await find(reopened).press('Escape')
  await rows(reopened).nth(2).waitFor()
  assert.equal(await rows(reopened).count(), 3)
  assert.equal(await button(history(reopened), `Open ${first.title}`).count(), 2)
  assert.deepEqual(downloads, ['boreal-release.md', 'harbor-release.txt', 'current-output.md'])
  assert.deepEqual(mutations, ['create', 'save', 'save', 'save'])
  assert.deepEqual(requests, [])
  assert.deepEqual(errors, [])
})
