import assert from 'node:assert/strict'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { chromium } from 'playwright'
import { makeProject } from '../server/store.mjs'

test('brief edits survive failed saves and live revisions until an explicit reload', async (t) => {
  let browser
  try {
    browser = await chromium.launch()
  } catch (error) {
    if (!error.message.includes("Executable doesn't exist")) throw error
    return t.skip('Install Playwright Chromium for the brief editor test')
  }
  t.after(() => browser.close())
  const { outputFiles } = await build({
    stdin: {
      loader: 'tsx',
      resolveDir: fileURLToPath(new URL('..', import.meta.url)),
      contents: `
        import { createRoot } from 'react-dom/client'
        import { flushSync } from 'react-dom'
        import type { Action, Snapshot } from './src/types'
        import './src/style.css'
        import './src/workspace.css'
        import './src/themes.css'
        import { Details } from './src/Details'
        const root = createRoot(document.querySelector('.modal'))
        window.calls = []
        const act: Action = (type, data) => {
          window.calls.push({type, ...data})
          return new Promise((resolve, reject) => {
            window.finish = ok => ok ? resolve(true) : reject(new Error('Save failed'))
          })
        }
        window.show = (s: Snapshot, foreground: boolean) => flushSync(() => root.render(
          <Details foreground={foreground} panel={{kind:'brief'}} p={s.projects[0]} snapshot={s} act={act}
            open={() => {}} close={() => root.unmount()} />
        ))
        window.stack = (p, depth) => flushSync(() => root.render(
          [1,2].slice(0, depth).map(i => <div key={i} hidden={i !== depth}>
            <Details foreground={i === depth} panel={{kind:'brief'}} p={p} act={act}
              open={() => {}} close={() => {}} />
          </div>)
        ))
      `,
    },
    jsx: 'automatic',
    bundle: true,
    write: false,
    outdir: 'memory',
  })
  const page = await browser.newPage({
    offline: true,
    viewport: { width: 390, height: 844 },
    locale: 'en-US',
    timezoneId: 'UTC',
  })
  page.setDefaultTimeout(4000)
  const errors = []
  page.on('pageerror', (error) => errors.push(error.message))
  await page.setContent(
    '<!doctype html><body style="margin:0"><div class="shade drawer panel-brief"><div class="modal"></div></div>',
  )
  const code = (ext) => outputFiles.find((file) => file.path.endsWith(ext)).text
  await page.addStyleTag({ content: code('.css') })
  await page.addScriptTag({ content: code('.js') })

  const original = makeProject('Atlas', '/fixture/atlas', 'main')
  const show = (p, foreground = true) =>
    page.evaluate(
      ([s, visible]) => window.show(s, visible),
      [{ projects: [p], online: true, signedIn: true }, foreground],
    )
  const calls = () => page.evaluate(() => window.calls)
  const button = (name) => page.getByRole('button', { name, exact: true })
  const save = button('Save brief')
  const focused = (locator) => locator.evaluate((el) => el === document.activeElement)
  const fields = ['Goals', 'Constraints', 'Conventions'].map((name) =>
    page.getByRole('textbox', { name, exact: true }),
  )
  const check = async (brief, frozen) => {
    for (const [i, value] of [brief.goals, brief.constraints, brief.conventions].entries()) {
      assert.equal(await fields[i].inputValue(), value)
      assert.equal(await fields[i].evaluate((el) => el.readOnly), frozen)
    }
  }
  const draft = { goals: 'Ship search', constraints: 'No external calls', conventions: 'Test offline' }
  await show(original)
  await check(original.brief, false)
  await fields[0].focus()
  for (const [i, text] of Object.values(draft).entries()) {
    if (i) await page.keyboard.press('Tab')
    assert.ok(await focused(fields[i]))
    await page.keyboard.insertText(text)
  }
  await show({ ...original, branch: 'feature' })
  await check(draft, false)
  await save.press('Enter')
  const first = { type: 'brief', ...draft, expectedRevision: 1 }
  assert.deepEqual(await calls(), [first])
  await check(draft, true)
  assert.ok(await save.isDisabled())
  assert.ok(await button('Cancel').isDisabled())
  await save.evaluate((el) => el.form.requestSubmit())
  assert.deepEqual(await calls(), [first])
  await page.evaluate(() => window.finish(false))
  await page.getByRole('button', { name: 'Save brief', disabled: false }).waitFor()
  await check(draft, false)
  assert.ok(await focused(save))

  // A second editor's revision arrives before the retry is rejected.
  const latest = { goals: 'Ship filters', constraints: 'Local data only', conventions: 'Use fixtures' }
  const history = [{ revision: 1, brief: original.brief }]
  const at = Date.UTC(2026, 3, 15, 12)
  const v2 = { ...original, brief: latest, briefRevision: 2, briefUpdatedAt: at, briefHistory: history }
  await save.press('Enter')
  await show(v2)
  await check(draft, true)
  await page.evaluate(() => window.finish(false))
  const reload = button('Edit latest')
  await reload.waitFor()
  assert.ok(await focused(reload))
  await page.getByRole('alert').waitFor()
  await check(draft, true)
  assert.ok(await save.isDisabled())
  await save.evaluate((el) => el.form.requestSubmit())
  assert.deepEqual(await calls(), [first, first])

  const compare = page.locator('summary').filter({ hasText: 'View latest' })
  await compare.press('Enter')
  assert.ok((await compare.evaluate((el) => el.parentElement.innerText)).includes(latest.conventions))
  await reload.press('Enter')
  assert.ok(await focused(fields[0]))
  await page
    .getByText(/Brief v2/)
    .first()
    .waitFor()
  await check(latest, false)
  const prior = page.locator('summary').filter({ hasText: 'Your draft · v1' })
  await prior.press('Space')
  const preserved = await prior.evaluate((el) => el.parentElement.innerText)
  for (const text of Object.values(draft)) assert.ok(preserved.includes(text), text)
  const merged = { ...latest, conventions: draft.conventions }
  await fields[2].fill(merged.conventions)
  await save.press('Enter')
  const v3 = {
    ...v2,
    brief: merged,
    briefRevision: 3,
    briefUpdatedAt: at + 60000,
    briefHistory: [...history, { revision: 2, at, brief: latest }],
  }
  await show(v3)
  await page.evaluate(() => window.finish(true))
  await button('Edit').waitFor()
  assert.ok(await focused(button('Edit')))
  const versions = page.locator('summary').filter({ hasText: 'Version history' })
  assert.equal(await versions.evaluate((el) => el.parentElement.open), false)
  await versions.press('Enter')
  const newest = page.locator('summary').filter({ hasText: /^v2/ })
  assert.equal(await newest.evaluate((el) => el.parentElement.open), false)
  await newest.press('Space')
  const past = await versions.evaluate((el) => el.parentElement.innerText)
  assert.match(past, /v2[\s\S]*Apr 15[\s\S]*Use fixtures[\s\S]*v1/)
  assert.doesNotMatch(past, /invalid date|1970/i)
  assert.ok(await page.locator('.rd-body').evaluate((el) => el.scrollWidth <= el.clientWidth + 1))

  // A short viewport approximates space left by a phone keyboard.
  await page.setViewportSize({ width: 390, height: 480 })
  await page.evaluate(() => {
    document.documentElement.dataset.theme = 'dark'
  })
  await button('Edit').press('Enter')
  await check(merged, false)
  assert.ok(await focused(fields[0]))
  await fields[0].fill('Discard this change')
  await button('Cancel').press('Enter')
  await button('Edit').press('Enter')
  await check(merged, false)
  // Another panel covers this one. New snapshots still arrive underneath it.
  const unsaved = { ...merged, goals: 'Edit in this tab' }
  const v4 = { ...v3, brief: { ...merged, goals: 'New goal elsewhere' }, briefRevision: 4 }
  await fields[0].fill(unsaved.goals)
  await fields[2].focus()
  await fields[2].evaluate((el) => el.scrollIntoView({ block: 'center' }))
  await show(v3, false)
  await check(unsaved, true)
  await save.evaluate((el) => el.form.requestSubmit())
  await show(v4, false)
  await show(v4)
  await check(unsaved, true)
  const review = button('Review v4')
  assert.ok(await review.evaluate((el) => el.getBoundingClientRect().bottom <= innerHeight))
  await page.keyboard.press('Tab')
  await page.keyboard.press('Tab')
  assert.ok(await focused(review))
  await page.keyboard.press('Enter')
  assert.ok(await focused(compare))
  assert.ok((await compare.evaluate((el) => el.parentElement.innerText)).includes(v4.brief.goals))
  assert.ok(await page.locator('.rd-body').evaluate((el) => el.scrollWidth <= el.clientWidth + 1))
  const other = makeProject('Atlas', '/fixture/other', 'main')
  await show(other)
  await check(other.brief, false)
  await show(v4)
  await check(unsaved, true)
  await button('Cancel').press('Enter')
  await show(other)
  await show(v4)
  assert.equal(await save.count(), 0)
  const third = { type: 'brief', ...merged, expectedRevision: 2 }
  assert.deepEqual(await calls(), [first, first, third])

  // Closing and reopening the same project cannot bypass a pending save.
  await button('Edit').press('Enter')
  await fields[0].fill(unsaved.goals)
  await save.press('Enter')
  await show(other)
  await check(other.brief, false)
  await show(v4)
  await check(unsaved, true)
  await save.evaluate((el) => el.form.requestSubmit())
  await page.evaluate(() => window.finish(false))
  await page.getByRole('button', { name: 'Save brief', disabled: false }).waitFor()
  await check(unsaved, false)
  assert.deepEqual(await calls(), [first, first, third, { type: 'brief', ...unsaved, expectedRevision: 4 }])
  // A reopened drawer still owns the same submitted draft. Resolve it only
  // on acknowledgement, even if a snapshot arrives first.
  await save.press('Enter')
  await show(other)
  await show(v4)
  await check(unsaved, true)
  const accepted = { ...v4, briefRevision: 5, brief: unsaved }
  await show(accepted)
  await page.evaluate(() => window.finish(true))
  await button('Edit').waitFor()
  assert.equal(await page.getByRole('alert').count(), 0)

  // An equal remote text does not acknowledge a different local draft.
  await button('Edit').click()
  await fields[0].fill(merged.goals)
  await show(other)
  const equal = { ...accepted, briefRevision: 6, brief: merged }
  await show(equal)
  await check(merged, true)
  await page.getByRole('alert').waitFor()
  await button('Cancel').click()

  // An accepted save can finish after the drawer unmounts.
  await button('Edit').click()
  await fields[0].fill(unsaved.goals)
  await save.press('Enter')
  await show(other)
  await page.evaluate(() => window.finish(true))
  const v7 = { ...equal, briefRevision: 7, brief: unsaved }
  await show(v7)
  assert.equal(await save.count(), 0)
  await show(other)
  await show({ ...v7, briefRevision: 8, brief: merged })
  assert.equal(await save.count(), 0)
  // A nested brief can submit the same draft or create a separate editor
  // with matching text. Returning to the parent clears only the former.
  const stack = (p, depth) => page.evaluate(([p, depth]) => window.stack(p, depth), [p, depth])
  const v8 = { ...v7, briefRevision: 8, brief: merged }
  await stack(v8, 1)
  await button('Edit').click()
  await fields[0].fill(unsaved.goals)
  await stack(v8, 2)
  await save.click()
  await stack(v8, 1)
  await check(unsaved, true)
  const v9 = { ...v8, briefRevision: 9, brief: unsaved }
  await stack(v9, 1)
  await page.evaluate(() => window.finish(true))
  await button('Edit').click()
  await fields[0].fill(merged.goals)
  await stack(v9, 2)
  await fields[0].fill('A new draft')
  await fields[0].fill(merged.goals)
  await save.click()
  await stack(v9, 1)
  await page.evaluate(() => window.finish(true))
  await stack({ ...v9, briefRevision: 10, brief: merged }, 1)
  await check(merged, true)
  await page.getByRole('alert').waitFor()
  assert.deepEqual(errors, [])
})
