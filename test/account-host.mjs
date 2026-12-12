// Boot the shipping server twice with real CLI processes and a loopback model.
// Keep this after the UI build so the browser exercises the release assets.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { copyFileSync, mkdirSync } from 'node:fs'
import { basename, join } from 'node:path'
import test from 'node:test'
import { setTimeout as wait } from 'node:timers/promises'
import { chromium } from 'playwright'
import { isolated } from './helpers/codex-loopback.mjs'
import { relayServer } from './helpers/relay-server.mjs'
import { temporaryRepository } from './temporary-repository.mjs'

async function poll(read) {
  const end = Date.now() + 8000
  do {
    const result = await read()
    if (result) return result
    await wait(50)
  } while (Date.now() < end)
  assert.fail('Timed out waiting for the account host')
}

test(
  'a renamed profile retains its conversation after a full server restart',
  { timeout: 35_000 },
  async (t) => {
    const browser = await chromium.launch()
    const relay = relayServer('account-host', { built: true })
    t.after(() => relay.cleanup(browser))
    const { root, c, requests } = await isolated(t, ({ input }) => {
      const prompt = input.findLast((x) => x.role === 'user').content[0].text
      assert.ok(['Check interface', 'Update docs'].includes(prompt))
      return 'Done · ' + prompt
    })
    const stopped = once(c.proc, 'exit')
    c.close()
    await stopped
    const home = join(relay.home, 'studio')
    mkdirSync(home)
    copyFileSync(join(root, 'config.toml'), join(home, 'config.toml'))
    Object.assign(relay.env, { CODEX_BIN: 'codex', CODEX_HOME: root })
    const cwd = temporaryRepository(t)
    async function boot(name) {
      relay.env.RELAY_CODEX_ACCOUNTS = JSON.stringify([{ name, home }])
      const url = await relay.start()
      const ready = await poll(async () => {
        const s = await relay.state()
        if (s.accounts?.length === 2 && s.accounts.every((a) => a.online && a.signedIn)) return s.accounts
      })
      assert.equal(ready[1].name, name)
      assert.ok(!JSON.stringify(ready).includes(root))
      assert.ok(!JSON.stringify(ready).includes(home))
      return { url, accountId: ready[1].id }
    }
    const { url, accountId } = await boot('Studio')
    async function call(type, fields) {
      const result = await fetch(url + '/api/action', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: url },
        body: JSON.stringify({ key: randomUUID(), type, ...fields }),
      })
      const body = await result.json()
      assert.equal(result.status, 200, body.error)
      return body.result
    }
    const project = await call('open', { cwd })
    const act = (type, data) => call(type, { project, ...data })
    const current = async () => (await relay.state()).projects.find((p) => p.id === project)
    const reader = await act('worker', { name: 'Reviewer', role: 'QA' })
    const writer = await act('worker', { name: 'Writer', role: 'Docs', accountId })
    await Promise.all([
      act('task', { title: 'Check interface', worker: reader }),
      act('task', { title: 'Update docs', worker: writer }),
    ])
    const saved = await poll(async () => {
      const p = await current()
      if (p.tasks.length === 2 && p.tasks.every((t) => t.status === 'completed')) return p
    })
    assert.equal(requests.length, 2)
    await relay.stop()
    assert.deepEqual(await boot('Team'), { url, accountId })
    const after = await current()
    assert.deepEqual(
      after.workers.map((w) => w.codex),
      saved.workers.map((w) => w.codex),
    )
    assert.deepEqual(
      after.tasks.map((t) => t.status),
      ['completed', 'completed'],
    )
    const page = await browser.newPage({ viewport: { width: 1300, height: 812 } })
    const errors = []
    page.on('pageerror', (e) => errors.push(e.message))
    page.setDefaultTimeout(5000)
    await page.goto(url)
    const button = (name) => page.getByRole('button', { name, exact: true })
    await button('Office').waitFor()
    if (!(await page.getByRole('heading', { name: basename(cwd) }).count())) {
      await page.locator('aside').getByText(basename(cwd), { exact: true }).first().click()
    }
    await button('Map').click()
    await button('Focus Writer').click()
    const panel = page.getByRole('complementary', { name: 'Map inspector' })
    await panel.getByText('Team', { exact: true }).waitFor()
    await panel.getByRole('button', { name: 'Open thread', exact: true }).click()
    await page.getByText('Done · Update docs', { exact: true }).first().waitFor()
    assert.equal(requests.length, 2)
    assert.deepEqual(errors, [])
  },
)
