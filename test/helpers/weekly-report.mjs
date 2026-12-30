import assert from 'node:assert/strict'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { chromium } from 'playwright'
import { button, poll } from './loopback-host.mjs'
import { relayServer } from './relay-server.mjs'

const fields = ['Client and project', 'Progress this week', 'Decisions needed', 'Next steps']
export const fresh = [
  'Fern Studio',
  'This week 82 proofs approved, previous week 73 proofs approved.',
  'No decision needed.',
  'Prepare final artwork on Friday.',
]
export const correction = 'Use three bullets in the summary.'
export const offlineOutput =
  '- Approved 82 proofs, up from 73 last week.\n- No decision needed.\n- Prepare final artwork on Friday.'
const privateDraft = 'Other customer EXCLUDED\nNot finished.'
const title = 'Other client draft'
const field = (page, name) => page.getByRole('textbox', { name, exact: true })

export async function weeklyReport({ offlineHome } = {}) {
  const relay = relayServer('weekly-report', { built: true })
  relay.env.CODEX_BIN = process.env.CODEX_BIN || 'codex'
  relay.env.CODEX_HOME = offlineHome || process.env.CODEX_HOME || join(homedir(), '.codex')
  if (offlineHome)
    for (const key of ['HTTP_PROXY', 'HTTPS_PROXY', 'NO_PROXY', 'OPENAI_BASE_URL'])
      relay.env[key] = process.env[key]
  let context
  const errors = []
  const approvals = []
  try {
    const url = await relay.start()
    async function launch() {
      await poll(async () => {
        const s = await relay.state()
        return s.online && s.signedIn
      }, 'Codex account')
      context = await chromium.launchPersistentContext(join(relay.home, 'user'), {
        viewport: { width: 1280, height: 810 },
      })
      context.setDefaultTimeout(9500)
      const page = context.pages()[0] ?? (await context.newPage())
      page.on('pageerror', (e) => errors.push(e.message))
      await page.route('**/api/desks/automations', (route) => {
        const body = route.request().postDataJSON()
        if (['schedule', 'once', 'supply', 'retry'].includes(body.action)) {
          approvals.push(body)
          if (
            approvals.length !== 1 ||
            body.action !== 'schedule' ||
            JSON.stringify(body.plan.inputs) !== JSON.stringify(fresh) ||
            body.plan.preference !== correction ||
            body.plan.account !== '' ||
            JSON.stringify(body).includes('EXCLUDED')
          )
            return route.abort()
        }
        return route.continue()
      })
      await page.goto(url + (approvals.length ? '/' : '/#start'))
      return page
    }
    let page = await launch()
    const click = (name) => button(page, name).click()
    const panel = () => page.getByRole('dialog', { name: 'Automations', exact: true })
    const box = (name) => panel().getByRole('checkbox', { name, exact: true })
    const change = async (action, perform) => {
      const response = page.waitForResponse(
        (r) => r.url().endsWith('/api/desks/automations') && r.request().postDataJSON().action === action,
      )
      const [r] = await Promise.all([response, perform?.()])
      if (!r.ok()) throw Error((await r.json()).error)
      return (await r.json()).result
    }
    await click('Writing routine')
    await page.getByRole('button', { name: /^Client update/ }).click()
    await click('Create workspace')
    await click('Automations')
    await change('learning', () => box('Learn from saved reports').click())
    await click('Close automations')
    for (let i = 1; i <= 2; i++) {
      const name = 'Fern report ' + i
      const prior = [
        'Fern Studio',
        'EXCLUDED previous week ' + (50 + i) + ' proofs',
        'Earlier decision ' + i,
        'Earlier task ' + i,
      ]
      for (const [n, label] of fields.entries()) await field(page, label).fill(prior[n])
      await field(page, 'Entry title').fill(name)
      await field(page, 'Output').fill(
        '- Completed ' + (50 + i) + ' proofs.\n- No decision.\n- Print samples.',
      )
      await click('Save entry')
      await button(page, 'Open ' + name).waitFor()
      if (i === 2) await page.getByText('Suggestion ready', { exact: true }).waitFor()
      await click('Automations')
      const detail = panel().locator('details').filter({ hasText: name }).first()
      await detail.locator('summary').click()
      await field(panel(), 'Correction for ' + name).fill(correction)
      const state = await change('correct', () => button(detail, 'Save correction').click())
      if (i === 1) assert.equal(state.suggestion, null)
      else assert.equal(state.suggestion.preference, correction)
      await click('Close automations')
      await click('Clear for next')
    }
    await field(page, 'Entry title').fill(title)
    await field(page, 'Output').fill(privateDraft)
    await click('Automations')
    const example = panel()
      .getByRole('region', { name: 'Suggested routine' })
      .getByRole('button', { name: 'Fern report 1', exact: true })
    await example.press('Enter')
    const saved = page.getByRole('dialog', { name: 'Saved example' })
    await saved.getByText('EXCLUDED previous week 51 proofs', { exact: true }).waitFor()
    assert.match(await saved.innerText(), /Completed 51 proofs/)
    assert.equal(await saved.getByText(correction, { exact: true }).count(), 1)
    await page.keyboard.press('Escape')
    await saved.waitFor({ state: 'hidden' })
    assert.ok(await example.evaluate((el) => el === document.activeElement))
    assert.equal(await field(panel(), 'Fresh ' + fields[1]).inputValue(), '')
    await click('Use suggested steps')
    assert.equal(await box('Include preference').isChecked(), false)
    await box('Include preference').check()
    assert.equal(await field(panel(), 'Preference').inputValue(), correction)
    for (const [n, label] of fields.entries()) await field(panel(), 'Fresh ' + label).fill(fresh[n])
    assert.equal(approvals.length, 0)
    const due = panel().locator('input[type=datetime-local]')
    const seconds = (await due.getAttribute('step')) === '1'
    const target = new Date(Date.now() + (seconds ? 9500 : 65000))
    const local = new Date(target.getTime() - target.getTimezoneOffset() * 60_000)
      .toISOString()
      .slice(0, seconds ? 19 : 16)
    await due.fill(local)
    const state = await change('schedule', () => click('Approve weekly schedule'))
    assert.equal(state.jobs.length, 1)
    assert.equal(state.jobs[0].status, 'scheduled')
    assert.equal(state.jobs[0].runs.length, 0)
    const status = panel().locator('.automation-status')
    await status
      .filter({ hasText: /Needs fresh inputs|Failed/ })
      .waitFor({ timeout: offlineHome ? 100000 : 375000 })
    if ((await status.innerText()) === 'Failed') throw Error('Scheduled report did not produce a draft.')
    await click('Review report')
    const original = panel().locator('.automation-runs details[open]')
    await original.getByText('Needs review', { exact: true }).waitFor()
    const generated = await change('inspect')
    const job = generated.jobs[0]
    assert.equal(job.status, 'needs-input')
    assert.deepEqual(job.plan.inputs, [])
    assert.equal(job.runs.length, 1)
    const run = job.runs[0]
    assert.equal(run.status, 'complete')
    assert.ok(run.at >= state.jobs[0].dueAt)
    assert.match(run.output, /82/)
    assert.match(
      run.output,
      /73|(?:increase|up|more|additional|gain|rose|higher).{0,20}\b9\b|\b9 (?:more|additional)|12[.,]3%/i,
    )
    assert.doesNotMatch(run.output, /EXCLUDED/)
    assert.equal(run.output.split('\n').filter((line) => /^\s*[-*•]\s/.test(line)).length, 3)
    assert.equal(await original.locator('pre').textContent(), run.output)
    const accepted = await change('review-report', () => click('Accept report'))
    assert.deepEqual(accepted.jobs[0].runs[0].review, { decision: 'accepted', version: 1 })
    assert.equal(accepted.jobs[0].generation, job.generation)
    assert.equal(accepted.jobs[0].dueAt, job.dueAt)
    assert.deepEqual(accepted.learning, generated.learning)
    const disabled = await change('disable', () => click('Disable'))
    assert.equal(disabled.jobs[0].status, 'disabled')
    assert.equal(disabled.jobs[0].dueAt, null)
    await click('Open as draft')
    await panel().waitFor({ state: 'hidden' })
    assert.equal(await field(page, 'Output').inputValue(), run.output)
    assert.equal(await field(page, fields[0]).inputValue(), '')
    await button(page, 'Review draft: ' + title).waitFor()
    await context.close()
    await relay.stop()
    assert.equal(await relay.start(), url)
    page = await launch()
    await click('Automations')
    await panel().getByText('Disabled', { exact: true }).waitFor()
    await panel().locator('.automation-runs summary').getByText('Accepted', { exact: true }).waitFor()
    assert.equal(await panel().locator('.automation-runs summary').count(), 1)
    await click('Close automations')
    await click('Review draft: ' + title)
    await click('Reopen draft')
    assert.equal(await field(page, 'Output').inputValue(), privateDraft)
    await button(page, 'Review draft: ' + run.title).waitFor()
    await click('Review draft: ' + run.title)
    await click('Reopen draft')
    assert.equal(await field(page, 'Output').inputValue(), run.output)
    const reviewed = 'Fern proofs reviewed'
    await field(page, 'Entry title').fill(reviewed)
    await field(page, 'Output').fill(run.output + '\nReady for internal review.')
    await click('Save entry')
    await button(page, 'Open ' + reviewed).waitFor()
    await click('Automations')
    await panel().locator('.automation-runs summary').click()
    await panel()
      .getByText('Saved from this run · ' + reviewed, { exact: true })
      .waitFor()
    assert.equal(await panel().locator('.automation-runs pre').textContent(), run.output)
    await panel().locator('.automation-runs summary').getByText('Accepted', { exact: true }).waitFor()
    await click('Open as draft')
    await page
      .getByText('This report was already saved. Your draft is still here.', { exact: true })
      .waitFor()
    assert.equal(await field(page, 'Output').inputValue(), run.output)
    assert.ok(await button(page, 'Save entry').isDisabled())
    await button(page, 'Review draft: ' + title).waitFor()
    assert.equal(approvals.length, 1)
    assert.deepEqual(errors, [])
  } finally {
    await relay.cleanup(context)
  }
}
