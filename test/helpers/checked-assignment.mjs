// Drive the production browser and host against a disposable repository. The
// harness commits only validated fixture data. It never executes generated code.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { randomInt } from 'node:crypto'
import { once } from 'node:events'
import { lstatSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'
import { isDeepStrictEqual } from 'node:util'
import { chromium } from 'playwright'
import { isolated } from './codex-loopback.mjs'
import { button, poll } from './loopback-host.mjs'
import { relayServer } from './relay-server.mjs'

export async function checkedAssignment({ offline, live = false }) {
  assert.ok(!!offline !== live, 'Choose an isolated test or explicitly enable a live turn.')
  const relay = relayServer('checked-assignment', { built: true })
  const cwd = join(relay.home, 'shipping')
  const git = (...args) =>
    execFileSync(
      'git',
      [
        '-c',
        'core.hooksPath=/dev/null',
        '-c',
        'user.name=Fixture',
        '-c',
        'user.email=example@example.invalid',
        ...args,
      ],
      {
        cwd,
        env: relay.env,
        encoding: 'utf8',
      },
    ).trim()
  const cartons = randomInt(14, 35)
  const capacity = randomInt(9, 19)
  const item = 'inventory.json'
  const initial = { north: capacity, south: 51, reserve: 6 }
  const corrected = { ...initial, north: capacity * cartons }
  const goal =
    'Update north in inventory.json to the total units in ' +
    cartons +
    ' cartons of ' +
    capacity +
    ' units each.'
  const expected =
    'In this disposable fixture edit only inventory.json. Keep all other counts. No Git writes, network or external tools. A fixture harness commits validated JSON and runs the checks separately. Report the arithmetic and the final count.'
  const command = 'node verify.mjs'
  const manifest = JSON.stringify({ version: 1, actions: { verify: command } })
  const verifier = `import { readFileSync } from 'node:fs'
import assert from 'node:assert/strict'
const read = file => JSON.parse(readFileSync(file, 'utf8'))
assert.deepEqual(read('inventory.json'), read('../expected.json'))
`
  let browser
  let ready = false
  const release = Promise.withResolvers()
  try {
    mkdirSync(cwd)
    git('init', '-q', '-b', 'main', '--template=')
    const write = (value) => writeFileSync(join(cwd, item), JSON.stringify(value))
    write(initial)
    writeFileSync(join(cwd, 'verify.mjs'), verifier)
    writeFileSync(join(cwd, 'relay.json'), manifest)
    git('add', '--', item, 'verify.mjs', 'relay.json')
    git('commit', '-qm', 'Initial inventory')
    const original = git('rev-parse', 'HEAD')
    function validate() {
      for (const [file, value] of [
        ['verify.mjs', verifier],
        ['relay.json', manifest],
        [item, corrected],
      ]) {
        const path = join(cwd, file)
        const stat = lstatSync(path)
        assert.ok(stat.isFile() && stat.nlink === 1 && stat.size < 4096)
        const contents = readFileSync(path, 'utf8')
        assert.deepEqual(file === item ? JSON.parse(contents) : contents, value)
      }
    }
    let revision
    function commit() {
      validate()
      assert.equal(git('status', '--porcelain'), 'M ' + item)
      git('commit', '-qm', 'Count units in northern warehouse', '--', item)
      revision = git('rev-parse', 'HEAD')
    }
    relay.env.CODEX_BIN = process.env.CODEX_BIN || 'codex'
    if (offline) {
      const { root, c } = await isolated(offline, (_, count) => {
        assert.equal(count, 1)
        write(corrected)
        commit()
        return 'Updated northern inventory to ' + corrected.north + ' units.'
      })
      const stopped = once(c.proc, 'exit')
      c.close()
      await stopped
      Object.assign(relay.env, {
        CODEX_HOME: root,
        HTTP_PROXY: 'http://127.0.0.1:1',
        HTTPS_PROXY: 'http://127.0.0.1:1',
        NO_PROXY: 'localhost,127.0.0.1',
      })
    } else relay.env.CODEX_HOME = process.env.CODEX_HOME || join(homedir(), '.codex')
    const url = await relay.start()
    const current = async () => (await relay.state()).projects.find((p) => p.cwd === cwd)
    await poll(async () => {
      const s = await relay.state()
      return s.online && s.signedIn && !s.accountChanged
    }, 'Codex sign-in')
    browser = await chromium.launch()
    const page = await browser.newPage({ viewport: { width: 840, height: 560 } })
    page.setDefaultTimeout(8500)
    const actions = []
    const errors = []
    page.on('pageerror', (e) => errors.push(e.message))
    await page.route('**/api/action', async (route) => {
      const { type } = route.request().postDataJSON()
      actions.push(type)
      if (type === 'checkPreview' && actions.filter((a) => a === type).length === 1) {
        const response = await route.fetch()
        ready = true
        await release.promise
        return route.fulfill({ response })
      }
      return route.continue()
    })
    const dialog = page.getByRole('dialog')
    await page.goto(url)
    await button(page, 'Show sidebar').click()
    await button(page.locator('.side-bottom'), 'Open repository').click()
    await dialog.getByLabel('Repository path').fill(cwd)
    await button(dialog, 'Open repository').click()
    await page.getByRole('textbox', { name: 'First assignment' }).fill(goal)
    await page.getByRole('checkbox', { name: 'Review result' }).check()
    await page.getByRole('textbox', { name: 'Expected result' }).fill(expected)
    await page.keyboard.press('Control+Enter')
    const until = Date.now() + (live ? 240000 : 14000)
    let pending
    while (!pending && Date.now() < until) {
      if (live && !revision) {
        let data
        const path = join(cwd, item)
        const stat = lstatSync(path, { throwIfNoEntry: false })
        if (stat?.isFile() && stat.nlink === 1 && stat.size < 4096) {
          try {
            data = JSON.parse(readFileSync(path, 'utf8'))
          } catch {}
          if (isDeepStrictEqual(data, corrected)) commit()
        }
      }
      const open = (await current()).issues.filter((i) => !i.closed)
      if (open.some((i) => i.kind !== 'review')) throw Error('The assignment needs attention.')
      pending = open.find((i) => i.kind === 'review')
      if (!pending) await wait(75)
    }
    assert.ok(revision && pending, 'Expected a committed correction and a pending review')
    assert.equal(git('rev-parse', 'HEAD^'), original)
    const review = async () => (await current()).issues.find((i) => i.id === pending.id)
    const task = (await current()).tasks[0]
    assert.equal(task.attempts.length, 1)
    assert.equal(task.attempts[0].after.revision, revision)
    assert.equal(task.attempts[0].after.dirty, false)
    await relay.restart(page)
    await button(page, 'Show sidebar').click()
    await page
      .locator('nav')
      .getByRole('button', { name: /^(Repository inbox|Inbox)/ })
      .click()
    await page.locator('.decision-row').filter({ hasText: pending.title }).click()
    const feedback = dialog.getByRole('textbox', { name: 'Request changes' })
    const verify = button(dialog, 'Verify final revision')
    const picker = dialog.getByRole('combobox', { name: 'Check to run' })
    const accept = button(dialog, 'Accept result')
    await verify.press('Enter')
    await poll(() => ready, 'preview response')
    await feedback.fill('Check the north count.')
    await feedback.evaluate((el) => el.setSelectionRange(10, 15, 'backward'))
    release.resolve()
    await picker.waitFor()
    assert.ok(
      await feedback.evaluate((el) => el === document.activeElement && el.selectionDirection === 'backward'),
    )
    assert.ok(
      await feedback.evaluate((el) => {
        const r = el.getBoundingClientRect()
        return el === document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)
      }),
      'The active feedback field must stay visible when the preview expands',
    )
    await page.keyboard.type('south')
    assert.equal(await feedback.inputValue(), 'Check the south count.')
    for (const status of ['failed', 'passed']) {
      if (status === 'passed') {
        writeFileSync(join(relay.home, 'expected.json'), JSON.stringify(corrected))
        await verify.press('Enter')
        await picker.waitFor()
        assert.ok(await picker.evaluate((el) => el === document.activeElement))
      }
      assert.equal(await picker.inputValue(), '')
      await picker.selectOption({ label: 'verify · relay.json' })
      await dialog.locator('.tc-scope').getByText(revision, { exact: true }).waitFor()
      await dialog.getByText(command, { exact: true }).waitFor()
      validate()
      assert.equal(git('status', '--porcelain'), '')
      await button(dialog, 'Run check').press('Enter')
      await poll(async () => (await review()).checkRuns?.at(-1)?.status === status, status + ' check')
      await dialog.locator('.tc-history > .tc-run .rd-pill[data-status="' + status + '"]').waitFor()
      assert.equal(await feedback.inputValue(), 'Check the south count.')
      assert.equal(await accept.isEnabled(), status === 'passed')
      assert.ok(!(await review()).closed)
    }
    await feedback.fill('')
    await accept.press('Enter')
    const receipt = await poll(async () => (await review()).acceptance, 'acceptance')
    await relay.restart(page)
    const saved = await review()
    const [fail, pass] = saved.checkRuns
    assert.equal(saved.checkRuns.length, 2)
    assert.deepEqual([fail.status, pass.status, pass.code, pass.revision], ['failed', 'passed', 0, revision])
    assert.deepEqual(
      [receipt.finalCheck, receipt.attempt, receipt.revision],
      [pass.id, task.attempts[0].id, revision],
    )
    assert.equal(saved.acceptance.finalCheck, pass.id)
    assert.deepEqual(
      actions.filter((a) => ['startFirstTask', 'runCheck', 'resolve'].includes(a)),
      ['startFirstTask', 'runCheck', 'runCheck', 'resolve'],
    )
    assert.deepEqual(errors, [])
  } finally {
    release.resolve()
    await relay.cleanup(browser)
  }
}
