import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import test from 'node:test'
import { CodexPool } from '../server/accounts/pool.mjs'
import { Coordinator } from '../server/coordinator.mjs'
import { Store, id, makeProject } from '../server/store.mjs'
import { detailsPage } from './helpers/details-page.mjs'

// The profiles share a label. The account id can also be reused by another
// provider after restart. Neither a label nor a live connection proves ownership.
function profile(account, provider, model) {
  const client = Object.assign(new EventEmitter(), {
    provider,
    online: true,
    signedIn: true,
    accountDefault: model,
    models: [{ id: model, name: model, defaultEffort: 'medium', efforts: ['medium'] }],
    claudeBinding: () => ({
      cwd: '/private-text-workspace',
      threadId: null,
      model,
      effort: 'medium',
      version: '2.1.251',
      status: 'signed-in',
      busy: false,
      retired: false,
    }),
    rpc: assert.fail,
  })
  return { id: account, name: 'Shared', client }
}

test('thread distinguishes Claude Code text settings, stale capabilities and a replacement provider', async (t) => {
  const ui = await detailsPage(t)
  if (!ui) return
  const { page, errors } = ui
  const db = new Store(':memory:')
  t.after(() => db.close())
  const p = makeProject('Docs', '/project-checkout', 'main')
  db.save(p)
  const primary = profile('default', 'codex', 'primary')
  const model = 'claude-sonnet-4-6'
  const analyst = profile('review', 'claude', model)
  const boot = (...others) => new Coordinator(db, new CodexPool([primary, ...others]))
  const c = boot(analyst)
  const worker = await c.action({
    type: 'worker',
    project: p.id,
    key: id(),
    name: 'Analyst',
    role: 'Review',
    accountId: 'review',
    receiveDelegation: false,
    model,
    effort: 'medium',
  })
  const show = async (snapshot) => {
    const panel = { kind: 'thread', id: worker }
    await page.evaluate(
      (args) => {
        document.querySelector('.shade').className = 'shade drawer panel-thread'
        document.documentElement.dataset.theme = 'dark'
        window.show(args)
      },
      [snapshot.projects[0], panel, snapshot],
    )
  }
  const button = (name) => page.getByRole('button', { name, exact: true })
  const checkout = page.locator('.rd-checkout')
  const identity = checkout.locator('.rd-checkout-account')
  const summary = checkout.locator('summary')
  const send = button('Send')
  const box = page.getByRole('textbox', { name: 'Message Analyst' })
  const fits = async () =>
    assert.ok(
      await checkout.evaluate(
        (el) => el.scrollWidth <= el.clientWidth && el.getBoundingClientRect().right <= innerWidth,
      ),
    )
  const initial = c.snapshot()
  const source = initial.projects[0].workers[0]
  assert.deepEqual(source.nextSettings, { model, effort: 'medium' })
  await page.setViewportSize({ width: 320, height: 680 })
  await show(initial)
  assert.match(await identity.innerText(), /Claude Code · Shared\s*Signed in/)
  assert.match(await summary.innerText(), /Text only.*claude-sonnet/s)
  await fits()
  await summary.press('Enter')
  assert.match(await checkout.innerText(), /No checkout, tools, delegation or steering/)
  assert.match(await checkout.innerText(), /claude-sonnet-4-6 · medium reasoning/)
  assert.doesNotMatch(
    await page.locator('.modal').innerText(),
    /Codex|Git changes|\/project-checkout|\/private-text-workspace|Ready for an assignment/,
  )
  await fits()
  await button('Thread options').press('Enter')
  assert.doesNotMatch(
    await page.locator('.rd-popup').innerText(),
    /Archive|Fork|Edit agent|terminal|teammate|Codex/,
  )
  await button('Thread options').press('Enter')
  await box.fill('/message')
  assert.ok(await button('Open command').isDisabled())
  await box.press('Enter')
  await box.fill('Review wording')
  assert.ok(await send.isEnabled())
  assert.equal(await button('Task with files').count(), 0)

  async function unavailable(snapshot, label) {
    await show(snapshot)
    assert.ok((await identity.innerText()).includes(label))
    assert.doesNotMatch(await checkout.innerText(), /Signed in|Replacement|primary|medium reasoning/)
    assert.match(await checkout.innerText(), /Settings unknown/)
    assert.ok(await send.isDisabled())
    await box.press('Enter')
    assert.equal(await box.inputValue(), 'Review wording')
    await fits()
  }
  // A new host can report the very same model and profile, without owning
  // the old conversation. Preserve the draft and prevent a second send.
  await unavailable(boot(analyst).snapshot(), 'New agent required')
  const stale = structuredClone(initial)
  stale.projects[0].activityStale = true
  await unavailable(stale, 'Last known')
  const changed = structuredClone(initial)
  changed.accounts[1].models[0].efforts = ['high']
  await unavailable(changed, 'Settings unverified')
  const duplicate = structuredClone(initial)
  duplicate.accounts.push(duplicate.accounts[1])
  await unavailable(duplicate, 'Ambiguous account')
  const mismatch = structuredClone(initial)
  mismatch.projects[0].workers[0].threadAccountMismatch = true
  await unavailable(mismatch, 'Account mismatch')
  analyst.client.signedIn = false
  await unavailable(c.snapshot(), 'Signed out')
  analyst.client.online = false
  analyst.client.emit('offline', 'lost connection')
  await unavailable(c.snapshot(), 'Offline')
  await unavailable(boot().snapshot(), 'Account unavailable')
  const other = profile('review', 'codex', model)
  other.name = 'Replacement'
  const replaced = boot(other).snapshot()
  assert.equal(replaced.projects[0].workers[0].threadAccountMismatch, true)
  await unavailable(replaced, 'Account mismatch')
  delete replaced.projects[0].workers[0].threadAccountMismatch
  await unavailable(replaced, 'Account mismatch')

  // A legacy Codex agent stays Codex if its profile id now belongs to Claude.
  const legacy = structuredClone(initial)
  delete legacy.projects[0].workers[0].provider
  await unavailable(legacy, 'Account mismatch')
  assert.match(await identity.innerText(), /Codex/)
  assert.doesNotMatch(await identity.innerText(), /review|Shared/)
  await page.setViewportSize({ width: 1150, height: 810 })
  await box.clear()
  const active = structuredClone(initial)
  active.projects[0].workers[0].run = { key: 'running', turn: 'turn', settings: source.nextSettings }
  await show(active)
  await box.fill('No steering')
  assert.ok(await send.isDisabled())
  assert.equal(await button('Steer now').count(), 0)
  await box.press('Enter')
  assert.ok(await button('Queue last').isEnabled())
  active.accounts[1].models = []
  await show(active)
  assert.match(
    await checkout.innerText(),
    /Current turn\s+claude-sonnet-4-6 · medium reasoning\s+Next turn\s+Settings unknown/,
  )
  assert.equal(await button('Queue last').count(), 0)
  assert.equal(await button('Queue next').count(), 0)
  assert.equal(await box.inputValue(), 'No steering')
  assert.deepEqual(await page.evaluate(() => window.events), [])
  assert.deepEqual(errors, [])
})
