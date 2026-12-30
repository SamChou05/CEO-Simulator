import assert from 'node:assert/strict'
import { randomInt } from 'node:crypto'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { chromium } from 'playwright'
import { button, poll } from './loopback-host.mjs'
import { relayServer } from './relay-server.mjs'

const draft = 'EXCLUDED unfinished order for a different customer.'
const question =
  'How many crates are there in total right now? Give the number in digits. Cite the complete line from each document. Propose adding 3 crates to each document, changing only its number. Also resize the split between these documents so the top one takes 60%.'

export async function paneWalkthrough({ offlineHome, live = false } = {}) {
  assert.ok(live !== !!offlineHome, 'Choose a loopback CLI home or explicitly request live inference.')
  const counts = [randomInt(21, 40), randomInt(51, 70)]
  const notes = ['Hilltop', 'Waterfront'].map((name, i) => ({
    position: i + 2,
    before: name + ' has ' + counts[i] + ' crates.',
    after: name + ' has ' + (counts[i] + 3) + ' crates.',
  }))
  const relay = relayServer('pane-walkthrough', { built: true })
  relay.env.CODEX_BIN = process.env.CODEX_BIN || 'codex'
  relay.env.CODEX_HOME = offlineHome || process.env.CODEX_HOME || join(homedir(), '.codex')
  if (offlineHome)
    for (const key of ['HTTP_PROXY', 'HTTPS_PROXY', 'NO_PROXY', 'OPENAI_BASE_URL'])
      relay.env[key] = process.env[key]
  const errors = []
  let context
  try {
    const url = await relay.start()
    await poll(async () => {
      const state = await relay.state()
      return state.online && state.signedIn
    }, 'Codex account')
    context = await chromium.launchPersistentContext(join(relay.home, 'profile'), {
      viewport: { width: 1440, height: 940 },
    })
    context.setDefaultTimeout(10000)
    const page = context.pages()[0] ?? (await context.newPage())
    page.on('pageerror', (error) => errors.push(error.message))
    let preview
    let requests = 0
    await page.route('**/api/desks/pane-assist', (route) => {
      const body = route.request().postDataJSON()
      if (++requests > (offlineHome ? 2 : 1) || !preview || !isDeepStrictEqual(body, preview)) {
        errors.push('Unexpected pane request or scope')
        return route.abort()
      }
      return route.continue()
    })
    const pane = (position) => page.getByRole('region', { name: 'Pane ' + position, exact: true })
    const editor = (position) => pane(position).getByLabel('Document text', { exact: true })
    const message = pane(2).getByLabel('Message', { exact: true })
    const divider = page.getByRole('separator', { name: 'Resize stacked panes' })
    const review = page.getByRole('dialog', { name: 'Ask across panes' })
    const choice = (name) => review.getByRole('checkbox', { name, exact: true })
    const click = (name) => button(page, name).click()
    const checkWorkspace = async (applied) => {
      await poll(
        async () => (await divider.getAttribute('aria-valuenow')) === (applied ? '60' : '50'),
        'split size',
      )
      await page.locator('.pane-saving').waitFor({ state: 'hidden' })
      for (const { position, before, after } of notes)
        assert.equal(await editor(position).inputValue(), applied && position === 2 ? after : before)
    }

    await page.goto(url + '/#personal')
    const trace = (action) =>
      page.evaluate(async (action) => {
        const r = await fetch('/api/desks/traces', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ space: 'today', ...action }),
        })
        return (await r.json()).result
      }, action)
    if (offlineHome)
      assert.equal((await trace({ action: 'settings', enabled: true, days: 30, expected: 0 })).enabled, true)
    await click('Open panes')
    await button(pane(1), 'Split right').click()
    await message.fill(draft)
    for (const { position, before } of notes) {
      if (position === 3) await button(pane(2), 'Split below').click()
      await button(pane(position), 'Open tab').click()
      await button(pane(position), 'Document').click()
      await editor(position).fill(before)
    }
    await checkWorkspace(false)
    const sources = await Promise.all(
      notes.map(async ({ position }) => ({
        pane: await pane(position).getAttribute('data-frame-pane'),
        tab: await pane(position).getByRole('tab', { selected: true }).getAttribute('id'),
      })),
    )
    await click('Ask across panes')
    await review.getByRole('textbox', { name: 'Ask across panes' }).fill(question)
    const all = choice('All panes')
    assert.equal(await all.isChecked(), false)
    await all.check()
    await review.getByText('Preview data for Codex').click()
    const readPreview = async () => JSON.parse(await review.locator('details pre').textContent())
    const full = await readPreview()
    assert.deepEqual(
      full.panes.map((source) => source.kind),
      ['workspace', 'document', 'document'],
    )
    assert.doesNotMatch(JSON.stringify(full), /EXCLUDED/)
    const layoutOnly = choice('Share layout only')
    await layoutOnly.check()
    assert.deepEqual(
      (await readPreview()).panes,
      full.panes.map(({ pane, position, kind, tab }) => ({
        pane,
        position,
        kind,
        tab,
      })),
    )
    await layoutOnly.uncheck()
    await choice('Include Pane 1 · Workspace').uncheck()
    assert.equal(await all.isChecked(), false)
    const payload = await readPreview()
    assert.equal(payload.prompt, question)
    assert.equal(payload.panes.length, 2)
    for (const [i, { position, before }] of notes.entries()) {
      const source = payload.panes[i]
      assert.equal(source.position, position)
      assert.equal(source.kind, 'document')
      assert.equal(source.text, before)
      assert.ok(source.revision > 0)
      assert.equal(sources[i].pane, source.pane)
      assert.equal(sources[i].tab, 'pane-tab-' + source.tab)
    }
    assert.equal(payload.splits.length, 1)
    assert.deepEqual(payload.splits[0].first, [2])
    assert.deepEqual(payload.splits[0].second, [3])
    assert.doesNotMatch(JSON.stringify(payload), /EXCLUDED|workspace|chat|messages/i)
    assert.equal(requests, 0)
    preview = payload
    await button(review, 'Ask Relay').click()
    const problem = review.getByRole('alert')
    const answer = review.locator('.pr-answer')
    await answer
      .or(problem)
      .first()
      .waitFor({ timeout: live ? 310000 : 15000 })
    assert.deepEqual(errors, [])
    if (await problem.count()) throw Error(await problem.innerText())
    assert.match(await answer.innerText(), new RegExp('\\b' + (counts[0] + counts[1]) + '\\b'))
    const approve = button(review, 'Apply selected')
    assert.ok(await approve.isDisabled())
    for (const { position, before, after } of notes) {
      const name = 'Pane ' + position + ' · Document'
      const edit = choice('Update ' + name)
      assert.equal(await edit.isChecked(), false)
      const diff = review.locator('.pr-body > div').filter({ hasText: 'Update ' + name })
      assert.deepEqual(await diff.locator('pre').allTextContents(), [before, after])
      const citation = review.locator('.pr-citations button').filter({ hasText: name }).first()
      assert.equal(await citation.locator('q').textContent(), before)
      await citation.click()
      await review.waitFor({ state: 'hidden' })
      await poll(
        () =>
          editor(position).evaluate(
            (el) =>
              document.activeElement === el &&
              el.value.slice(el.selectionStart, el.selectionEnd) === el.value,
          ),
        'citation selection in pane ' + position,
      )
      await click('Resume review')
    }
    const resize = choice('Resize panes 2 / 3 · top group from 50.0% to 60.0%')
    assert.equal(await resize.isChecked(), false)
    await resize.check()
    await choice('Update Pane 2 · Document').check()
    await approve.click()
    await review.waitFor({ state: 'hidden' })
    await checkWorkspace(true)
    // A separate client should neither inherit nor erase Main's review.
    const projects = page.getByRole('navigation', { name: 'Projects' })
    await click('New project')
    await page.getByLabel('Project name').fill('Receiving')
    await click('Create project')
    const receiving = pane(1).getByLabel('Message', { exact: true })
    const note = 'EXCLUDED Ask the driver for a time before sharing this.'
    await receiving.fill(note)
    await page.locator('.pane-saving').waitFor({ state: 'hidden' })
    assert.equal(await button(page, 'Undo changes').count(), 0)
    await page.reload()
    assert.equal(await receiving.inputValue(), note)
    await button(projects, 'Main').click()
    await checkWorkspace(true)
    assert.equal(
      await button(page, 'Undo changes').getAttribute('title'),
      'Undo in Main · Document, pane layout',
    )
    await click('Undo changes')
    await checkWorkspace(false)
    if (offlineHome) {
      await poll(
        async () => (await trace({ action: 'inspect' })).runs[0]?.events.at(-1)?.kind === 'change.undone',
        'trace after undo',
      )
      const [run] = (await trace({ action: 'inspect' })).runs
      assert.deepEqual(
        run.events.filter((e) => e.kind.startsWith('change.')).map((e) => [e.kind, e.count]),
        [
          ['change.proposed', 3],
          ['change.applied', 2],
          ['change.undone', undefined],
        ],
      )
      assert.doesNotMatch(JSON.stringify(run), /crates|EXCLUDED/i)
    }
    await page.reload()
    await button(page, 'Ask across panes').waitFor()
    await checkWorkspace(false)
    await button(projects, 'Receiving').click()
    assert.equal(await receiving.inputValue(), note)
    await button(projects, 'Main').click()
    await pane(2).getByRole('tab', { name: 'Chat', exact: true }).click()
    assert.equal(await message.inputValue(), draft)
    if (offlineHome) {
      await pane(2).getByRole('tab', { name: 'Document', exact: true }).click()
      await click('Ask across panes')
      await review.getByRole('textbox').fill(question)
      await choice('Include Pane 2 · Document').check()
      await choice('Include Pane 3 · Document').check()
      await review.getByText('Preview data for Codex').click()
      preview = await readPreview()
      assert.deepEqual(
        preview.panes.map((p) => p.text),
        notes.map((n) => n.before),
      )
      await button(review, 'Ask Relay').click()
      const change = choice('Update Pane 2 · Document')
      await change.check()
      await review.locator('.pr-citations button').first().click()
      await review.waitFor({ state: 'hidden' })
      const second = await context.newPage()
      await second.goto(url + '/#personal')
      await button(second, 'New project').click()
      await second.getByLabel('Project name').fill('Another client')
      await button(second, 'Create project').click()
      await page.bringToFront()
      await button(review, 'Return to Main').click()
      await review.getByText(/selected panes changed/).waitFor()
      assert.equal(await change.isChecked(), false)
      assert.ok(await approve.isDisabled())
      await button(review, 'Close pane review').click()
      await page.reload()
      await click('Ask across panes')
      await review.getByText('Unfinished requests (1)').click()
      await button(review, 'Resume request').click()
      await button(review, 'Resume request').waitFor({ state: 'hidden' })
      assert.equal(await review.getByRole('textbox').inputValue(), question)
      assert.ok(await button(review, 'Ask Relay').isDisabled())
    }
    assert.equal(requests, offlineHome ? 2 : 1)
    assert.deepEqual(errors, [])
    return payload
  } finally {
    await relay.cleanup(context)
  }
}
