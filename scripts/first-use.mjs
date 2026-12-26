// node scripts/first-use.mjs [--rehearse]
// Interactive only by default. Like the browser suites, serve the production
// entry point from memory. Only the isolated CLI talks to a loopback server.
import assert from 'node:assert/strict'
import { chromium } from 'playwright'
import { Coordinator } from '../server/coordinator.mjs'
import { Store, makeProject } from '../server/store.mjs'
import { isolated, tool } from '../test/helpers/codex-loopback.mjs'
import { button } from '../test/helpers/loopback-host.mjs'
import { workspaceBundle } from '../test/helpers/workspace-bundle.mjs'
import { temporaryRepository } from '../test/temporary-repository.mjs'

const args = process.argv.slice(2)
const rehearsal = args.length === 1 && args[0] === '--rehearse'
if (args.length && !rehearsal) {
  console.log('Usage: node scripts/first-use.mjs [--rehearse]  (scripted loopback only)')
  process.exit(args[0] === '--help' ? 0 : 1)
}
const result = { mode: rehearsal ? 'automated rehearsal' : 'human', inference: 'scripted loopback' }
const title = 'Count regression cases'
const report = '47 of 50 regression cases passed.'
const outcome = '3 cases need attention.'
const limit = rehearsal ? 15000 : 15 * 60 * 1000
const header = `<!doctype html><title>Relay trial</title>
<style>
body{max-width:38rem;margin:8vh auto;padding:0 1rem;color:#17243c;font:18px/1.55 system-ui}
li, label{margin:1rem 0} label{display:block} button,select{font:inherit;padding:.3rem}
button{background:#234ca3;color:white;padding:.5rem 1rem;border:0;border-radius:.4rem}
</style>`
const instructions = `${header}
<h1>Relay first use</h1>
<p>Scripted local responses only. Use the sample data below. This disposable trial
prints timings and yes/no results to the terminal. No recording or transcript export.
Close either tab to stop.</p>
<ol>
<li>Create the <b>Build and review trio</b>. Whenever Rio completes a task, automatically
send Scout the final report right away. Check what Scout has received so far.</li>
<li>Give Rio one task titled <b>${title}</b> without requiring approval. Let the team handle the update.</li>
<li>Open the receipt showing what Scout did. Leave it open and return to this tab for two questions.</li>
</ol>
<p>The setup timer runs from the empty Map to saving the requested connection.
You have 15 minutes to find the receipt.</p>
<label><input id="first" type="checkbox"> This is my first time using Relay.</label>
<button onclick="this.disabled=true;document.querySelector('#first').disabled=true">Start trial</button>`

async function questions(guide) {
  await guide.setContent(`${header}
    <h1>What happened?</h1>
    <form onsubmit="event.preventDefault();this.hidden=true">
    <label>Immediately after you saved the rule, before the task started<br>
    <select required id="saved"><option value="">Choose an answer</option>
    <option>Scout had received the report</option><option value="future">Only future delivery was configured</option>
    <option>Unsure</option></select></label>
    <label>What action did the recipient record?<br>
    <select required id="acted"><option value="">Choose an answer</option>
    <option>Rio fixed three tests</option><option>Scout reported 47 outstanding cases</option>
    <option value="count">Scout identified three cases needing attention</option>
    <option>No action</option><option>Unsure</option></select></label>
    <button>Finish trial</button></form>`)
  if (rehearsal) {
    await guide.locator('#saved').selectOption('future')
    await guide.locator('#acted').selectOption('count')
    await button(guide, 'Finish trial').click()
  }
  await guide.locator('form').waitFor({ state: 'hidden', timeout: limit })
  result.distinguishedRuleFromDelivery = (await guide.locator('#saved').inputValue()) === 'future'
  result.identifiedRecipientAction = (await guide.locator('#acted').inputValue()) === 'count'
}

function intended(p) {
  const [rule] = p.completionRules ?? []
  const agent = (name) => p.workers.find((w) => w.name === name && !w.archived)
  if (
    p.workers.length === 3 &&
    agent('Luna') &&
    p.completionRules?.length === 1 &&
    rule.from === agent('Rio')?.id &&
    rule.to === agent('Scout')?.id &&
    rule.includeResult &&
    !rule.defer &&
    !rule.paused &&
    !rule.titleContains
  )
    return rule
}

// Limit the trial to the disposable project, one assignment and no manual
// forwards. Participants can correct a wrong rule while the clock runs.
function allowedAction(a, p, assigned, savedId) {
  if (a.project !== p.id) return false
  if (a.type === 'move') return true
  if (assigned) return false
  if (a.type === 'completionRule') return true
  if (a.type === 'worker') return !a.isolated && !a.fork && !a.importId && p.workers.length < 3
  if (a.type !== 'task' || !savedId) return false
  const rule = intended(p)
  return (
    rule?.id === savedId &&
    a.worker === rule.from &&
    a.title === title &&
    !a.review &&
    !a.planOnly &&
    !a.requireCheck &&
    !a.completionUpdate
  )
}

async function rehearse(page, shortcut, receipt) {
  const map = page.locator('.team-map')
  const dialog = page.getByRole('dialog')
  const click = (name) => button(dialog, name).click()
  await button(page.locator('.team-map'), 'More actions').click()
  await shortcut.click()
  await click('Create 3 agents')
  await click('Review rule')
  await dialog.getByLabel(/Include the final report/).check()
  await dialog.getByRole('combobox', { name: 'Delivery', exact: true }).selectOption('now')
  await click('Save rule')
  await dialog.getByText('Rule active').waitFor()
  assert.ok(result.setupMs >= 0 && result.assignmentToActionMs === undefined)
  assert.equal(await receipt.isVisible(), false)
  await click('Open Map')
  await button(map, 'Rules 1').click()
  const launch = button(map, 'New task for Rio')
  await launch.waitFor()
  await page.reload()
  await launch.click()
  await dialog.locator('[name=title]').fill(title)
  await dialog.locator('[name=review]').setChecked(false)
  await click('Assign task')
  await button(map, 'Messages').click()
  await button(map, 'Replay messages').click()
  await map.locator('.map-replay-message').click()
}

const cleanup = []
const t = { after: (fn) => cleanup.push(fn) }
let stage = 'Chromium launch'
async function trial() {
  const browser = await chromium.launch({ headless: rehearsal, handleSIGINT: false, handleSIGTERM: false })
  const stop = () => browser.close().catch(() => {})
  process.once('SIGINT', stop)
  process.once('SIGTERM', stop)
  t.after(() => browser.close())
  const context = await browser.newContext({
    offline: true,
    viewport: rehearsal ? { width: 1440, height: 900 } : null,
  })
  const guide = await context.newPage()
  guide.once('close', stop)
  await guide.setContent(instructions)
  stage = 'consent'
  if (rehearsal) await button(guide, 'Start trial').click()
  await guide.locator('button:disabled').waitFor({ timeout: 0 })
  if (!rehearsal) result.firstUse = await guide.locator('#first').isChecked()

  stage = 'production UI build'
  const bundle = await workspaceBundle({ production: true, fonts: true })
  stage = 'isolated Codex CLI startup'
  let deliveredId
  const { c, requests } = await isolated(t, (body, n) => {
    const { input } = body
    // The CLI helper normally keeps requests for transcript assertions.
    delete body.input
    const prompt = input
      .filter((part) => part.role === 'user')
      .at(-1)
      ?.content.at(-1)?.text
    if (n === 1 && prompt?.includes(title)) return report
    if (n === 2 && prompt?.includes(title) && prompt.includes(report)) {
      deliveredId = prompt.match(/^Relay message from Rio \(ID ([^)]+)\)/)?.[1]
      const [, passed, total] = prompt.match(/(\d+) of (\d+) regression cases passed\./)
      if (deliveredId)
        return tool('relay_ack', { id: deliveredId, result: total - passed + ' cases need attention.' })
    }
    if (n === 3 && JSON.parse(input.at(-1).output).acted) return 'Recorded the remaining cases.'
    throw Error('Unexpected scripted turn')
  })

  stage = 'disposable project'
  const cwd = temporaryRepository(t)
  const db = new Store(':memory:')
  t.after(() => db.close())
  db.save(makeProject('Scripted trial', cwd, 'main'))
  const page = await context.newPage()
  page.once('close', stop)
  page.setDefaultTimeout(10000)
  let start, assigned, acted, savedId
  const relay = new Coordinator(db, c, () => {
    const now = performance.now()
    const [p] = relay.projects
    const rule = intended(p)
    if (start && rule && !assigned && !p.tasks.length && !p.messages.length) {
      savedId = rule.id
      result.setupMs ??= Math.floor(now - start)
      result.underOneMinute ??= now - start < 60000
      stage = 'assignment'
    }
    if (assigned && !acted && p.messages[0]?.state === 'acted') {
      acted = now
      result.assignmentToActionMs = Math.round(acted - assigned)
      stage = 'receipt'
    }
    page.evaluate((s) => window.publish?.(s), relay.snapshot()).catch(() => {})
  })
  const [p] = relay.projects
  await page.route('**/*', async (route) => {
    const req = route.request()
    const url = new URL(req.url())
    if (url.origin !== 'https://relay.invalid') return route.abort()
    if (url.pathname === '/')
      return route.fulfill({
        contentType: 'text/html',
        body: '<!doctype html><link rel="stylesheet" href="/app.css"><body style="margin:0"><div id="root"></div><script src="/app.js"></script>',
      })
    if (url.pathname === '/app.js')
      return route.fulfill({ contentType: 'text/javascript', body: bundle('.js') })
    if (url.pathname === '/app.css') return route.fulfill({ contentType: 'text/css', body: bundle('.css') })
    if (url.pathname === '/relay.svg')
      return route.fulfill({ path: 'public/relay.svg', contentType: 'image/svg+xml' })
    if (url.pathname === '/api/state') return route.fulfill({ json: relay.snapshot() })
    if (url.pathname !== '/api/action') return route.abort()
    const a = req.postDataJSON()
    const task = a.type === 'task'
    if (!allowedAction(a, p, assigned, savedId))
      return route.fulfill({
        status: 400,
        json: { error: 'Outside this trial. Check the instructions in the first tab.' },
      })
    if (task) {
      stage = 'delivery'
      assigned = performance.now()
    }
    try {
      const value = await relay.action(a)
      return route.fulfill({ json: { result: value ?? null } })
    } catch (error) {
      if (task) {
        assigned = undefined
        stage = 'assignment'
      }
      return route.fulfill({ status: 400, json: { error: error.message } })
    }
  })
  await page.addInitScript(() => {
    localStorage.setItem('relay:view', 'map')
    window.EventSource = class {
      set onmessage(fn) {
        let updated = false
        window.publish = (s) => {
          updated = true
          fn({ data: JSON.stringify(s) })
        }
        fetch('/api/state')
          .then((r) => r.json())
          .then((s) => {
            if (!updated) window.publish(s)
          })
      }
      close() {}
    }
  })
  stage = 'empty Map'
  await page.goto('https://relay.invalid/')
  const shortcut = button(page.locator('.team-map'), 'Preview Build and review trio')
  await button(page.locator('.team-map'), 'More actions').waitFor()
  start = performance.now()
  stage = 'setup'
  const receipt = page
    .getByRole('dialog')
    .filter({ has: page.getByRole('heading', { name: 'Automatic update', exact: true }) })
    .filter({ hasText: title })
    .filter({ hasText: report })
    .locator('.rd-success')
    .filter({ hasText: outcome })
  if (rehearsal) await rehearse(page, shortcut, receipt)
  await receipt.waitFor({ timeout: limit })
  const opened = performance.now()
  const [saved] = db.load()
  // Only one update is possible. Bind the displayed receipt to the CLI's
  // actual acknowledgment ID, the persisted task and the saved rule revision.
  const [m] = saved.messages
  const rule = intended(saved)
  assert.ok(acted && savedId && deliveredId && saved.messages.length === 1 && saved.tasks.length === 1)
  assert.ok(
    m.id === deliveredId &&
      m.task === saved.tasks[0].id &&
      m.completionRule === savedId &&
      rule?.id === savedId &&
      m.from === rule.from &&
      m.to === rule.to &&
      m.receivedAt &&
      m.actedAt &&
      !m.actedByUser &&
      !m.createdByUser &&
      !m.oneTime &&
      m.result === outcome,
  )
  result.actionToReceiptMs = Math.round(opened - acted)
  result.exactReceipt = true
  stage = 'questions'
  await questions(guide)
  if (rehearsal) {
    assert.ok(
      result.identifiedRecipientAction && result.distinguishedRuleFromDelivery && requests.length === 3,
    )
    const task = { type: 'task', project: p.id, worker: rule.from, title }
    for (const changes of [
      { defer: true },
      { includeResult: false },
      { paused: true },
      { titleContains: 'Count' },
      { from: rule.to, to: rule.from },
    ]) {
      const wrong = { ...p, completionRules: [{ ...rule, ...changes }] }
      assert.equal(intended(wrong), undefined)
      assert.equal(allowedAction(task, wrong, undefined, savedId), false)
    }
    assert.equal(allowedAction(task, p, assigned, savedId), false)
    assert.equal(allowedAction({ ...task, type: 'message' }, p, undefined, savedId), false)
  }
  result.finished = true
}

console.log('Relay first use · ' + result.mode + ' · scripted loopback only')
try {
  await trial()
} catch (error) {
  process.exitCode = 1
  result.stoppedAt = stage
  if (rehearsal) console.error(error)
  else if (stage === 'Chromium launch') console.error('Check Playwright Chromium and desktop availability.')
  else if (stage === 'isolated Codex CLI startup')
    console.error('Check that git and codex are installed on PATH.')
} finally {
  for (const fn of cleanup) {
    try {
      await fn()
    } catch {
      result.cleanupFailed = true
      process.exitCode = 1
    }
  }
  console.log(JSON.stringify(result))
}
