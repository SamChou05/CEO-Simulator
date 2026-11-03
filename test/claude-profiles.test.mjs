import assert from 'node:assert/strict'
import { existsSync, readFileSync, writeFileSync, chmodSync, symlinkSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { chromium } from 'playwright'
import { makeProject, Store } from '../server/store.mjs'
import { temporaryRepository } from './temporary-repository.mjs'
import { relayServer } from './helpers/relay-server.mjs'
import { workspaceBundle } from './helpers/workspace-bundle.mjs'

// Exercise the installed host, sockets and real PTYs with a local stand-in for Claude Code.
async function fake() {
  const fs = await import('node:fs')
  const { HOME, CLAUDE_CONFIG_DIR: dir, CLAUDE_CODE_SAFE_MODE: safe } = process.env
  const args = process.argv.slice(2)
  const name = dir.split('/').at(-1)
  if (
    process.env.ANTHROPIC_API_KEY ||
    process.env.CLAUDE_CODE_OAUTH_TOKEN ||
    process.env.RELAY_DB ||
    dir !== HOME + '/.relay/claude-interactive/' + name ||
    safe !== '1'
  )
    process.exit(3)
  const login = dir + '/signed-in'
  if (args[0] === '--version') return console.log('2.1.251 (Claude Code)')
  if (args[0] === 'auth') {
    if (process.cwd() !== dir) process.exit(4)
    if (args.join(' ') === 'auth login --claudeai') {
      console.log('private-browser-link')
      console.error('private-diagnostic')
      return fs.writeFileSync(login, name, { flag: 'wx' })
    }
    if (args.join(' ') !== 'auth status') process.exit(5)
    const user = fs.existsSync(login) && fs.readFileSync(login, 'utf8')
    if (!user) process.exitCode = 1
    return console.log(
      JSON.stringify({
        loggedIn: !!user,
        email: user + '@private.invalid',
        subscriptionType: 'max',
        authMethod: user === 'other' ? 'api_key' : 'claude.ai',
        apiProvider: 'firstParty',
        configDirectory: user === 'wrong' ? HOME : dir,
      }),
    )
  }
  if (
    !process.stdin.isTTY ||
    args.join(' ') !== '--safe-mode --setting-sources user --permission-mode default --no-chrome'
  )
    process.exit(6)
  fs.writeFileSync(dir + '/started', process.cwd(), { flag: 'wx' })
  console.log('Ready ' + name)
  for await (const chunk of process.stdin) fs.appendFileSync(dir + '/input', chunk)
}

async function host(t) {
  const service = relayServer('claude-profiles', { built: existsSync('dist/index.html') })
  t.after(() => service.cleanup())
  const cwd = temporaryRepository(t)
  const store = new Store(service.db)
  const p = makeProject('Demo shop', cwd, 'main')
  p.workers = [{ id: 'one', name: 'Ada', role: 'Tester', chat: [], skin: 0 }]
  store.save(p)
  store.close()
  const path = join(service.home, 'scripted.mjs')
  writeFileSync(path, '#!' + process.execPath + '\nawait (' + fake.toString() + ')()\n', { mode: 0o700 })
  Object.assign(service.env, {
    RELAY_CLAUDE_BIN: path,
    ANTHROPIC_API_KEY: 'unused',
    CLAUDE_CODE_OAUTH_TOKEN: 'unused',
  })
  const root = join(service.home, '.relay', 'claude-interactive')
  const url = await service.start()
  const request = async (action, name, review) => {
    const response = await fetch(url + '/api/claude-profiles', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: url },
      body: JSON.stringify({ action, name, review }),
    })
    const text = await response.text()
    assert.doesNotMatch(text, /private|signed-in@|scripted|claude-interactive|unused/)
    return JSON.parse(text)
  }
  return { service, url, request, root, cwd, path }
}

test('native Claude profiles keep sign-in inside the CLI and reject stale, unsafe and non-subscription profiles', async (t) => {
  const { service, request, root, path } = await host(t)
  assert.deepEqual((await request('list')).names, [])
  for (const bad of ['../work', 'sk-ant-api-key', 'name@site', 'a/b', 'UPPER', 'a;echo']) {
    assert.equal((await request('add', bad)).status, 'invalid')
  }
  const work = await request('add', 'work')
  const personal = await request('add', 'personal')
  assert.equal(work.status, 'signed-out')
  assert.equal((await request('login', 'work', personal.review)).status, 'changed')
  assert.equal((await request('login', 'work', work.review)).status, 'signed-in')
  assert.equal((await request('login', 'work', work.review)).status, 'changed')
  assert.equal((await request('check', 'personal')).status, 'signed-out')
  const login = join(root, 'work', 'signed-in')
  writeFileSync(login, 'other')
  assert.equal((await request('check', 'work')).status, 'unsupported-auth')
  writeFileSync(login, 'wrong')
  assert.equal((await request('check', 'work')).status, 'config-mismatch')
  symlinkSync(join(root, 'work'), join(root, 'link'))
  assert.equal((await request('add', 'link')).status, 'unavailable')
  chmodSync(path, 0o777)
  assert.equal((await request('check', 'personal')).status, 'missing')
  assert.doesNotMatch(service.log, /private-browser|private-diagnostic|@private/)
  assert.doesNotMatch(
    JSON.stringify(await service.state()),
    /claude-interactive|@private|private-browser|private-diagnostic/,
  )
  await service.stop()
  await service.start()
  assert.deepEqual((await request('list')).names, ['personal', 'work'])
})

test('Settings to Terminal opens two interactive Claude subscriptions and targets typed input to each pane', async (t) => {
  const { service, root, url, cwd } = await host(t)
  const assets = await workspaceBundle({ production: true })
  let browser
  try {
    browser = await chromium.launch()
  } catch (e) {
    if (e.message.includes("Executable doesn't exist")) return t.skip('Install Playwright Chromium')
    throw e
  }
  t.after(() => browser.close())
  const page = await browser.newPage({ viewport: { width: 1440, height: 930 } })
  page.setDefaultTimeout(6000)
  const errors = []
  page.on('pageerror', (e) => errors.push(e.message))
  await page.route('**/*', (route) => {
    const target = new URL(route.request().url())
    if (target.origin !== url) return route.abort()
    if (target.pathname === '/')
      return route.fulfill({ contentType: 'text/html', body: '<!doctype html><div id="root"></div>' })
    return route.continue()
  })
  await page.goto(url)
  await page.addStyleTag({ content: assets('.css') })
  await page.addScriptTag({ content: assets('.js') })
  const button = (name) => page.getByRole('button', { name, exact: true })
  const add = async (name) => {
    await page.getByLabel('New Claude profile label').fill(name)
    await button('Add profile').click()
    await button('Sign in with browser').click()
    await page
      .getByRole('region', { name: 'Claude subscriptions' })
      .getByText(/Signed in · max/)
      .waitFor()
  }
  const file = (name, f) => join(root, name, f)
  await page.locator('aside .connection').press('Enter')
  await button('Manage profiles').click()
  await add('personal')
  assert.ok(!existsSync(file('personal', 'started')))
  await button('Open in Terminal · personal').click()
  const launch = button('Start Claude Code · personal')
  await launch.waitFor()
  writeFileSync(file('personal', 'signed-in'), 'different')
  await launch.click()
  await page.getByText('Check the Claude Code installation and sign-in again.').waitFor()
  assert.ok(!existsSync(file('personal', 'started')))
  writeFileSync(file('personal', 'signed-in'), 'personal')
  await button('Claude Code').click()
  await launch.waitFor()
  const head = join(cwd, '.git', 'HEAD')
  const original = readFileSync(head)
  writeFileSync(head, 'ref: refs/heads/changed\n')
  await launch.click()
  await page.getByText(/checkout or branch changed/).waitFor()
  assert.ok(!existsSync(file('personal', 'started')))
  writeFileSync(head, original)
  await page.getByTitle('Refresh actions').click()
  await button('Claude Code').click()
  await launch.click()
  await button('Claude · personal').waitFor()
  await button('Claude Code').click()
  await page.getByRole('combobox', { name: 'Claude profile', exact: true }).selectOption('')
  await add('work')
  await button('Start Claude Code · work').click()
  await button('Split with Claude · personal').click()
  for (const name of ['personal', 'work']) {
    await page
      .getByRole('group', { name: 'Claude · ' + name })
      .locator('.term-empty')
      .waitFor({ state: 'hidden' })
    await button('Focus Claude · ' + name).click()
    await page.keyboard.type('only ' + name)
    await page.keyboard.press('Enter')
    for (let i = 0; i < 50 && !existsSync(file(name, 'input')); i++)
      await new Promise((resolve) => setTimeout(resolve, 40))
    assert.equal(readFileSync(file(name, 'started'), 'utf8'), cwd)
    assert.equal(readFileSync(file(name, 'input'), 'utf8'), 'only ' + name + '\n')
  }
  const state = await service.state()
  assert.deepEqual(state.projects[0].tasks, [])
  assert.equal(
    state.subagentAccounts?.some((r) => r.provider === 'claude'),
    false,
  )
  assert.doesNotMatch(JSON.stringify(state), /only personal|only work|@private|claude-interactive/)
  assert.deepEqual(errors, [])
  await page.close()
})
