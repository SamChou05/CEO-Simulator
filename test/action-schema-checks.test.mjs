import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test, { mock } from 'node:test'
import { setCheckRequirement } from '../server/checks/requirements.mjs'
import { actionCatalog } from '../server/terminal/actions.mjs'

// Hold checkout identity fixed so that only a manifest edit can make the
// previous review stale, as happens with an ignored relay.json.
test('task checks filter both preview and launch, and bind the pass to reviewed metadata', async (t) => {
  if (!mock.module) {
    const env = { ...process.env }
    delete env.NODE_TEST_CONTEXT
    const child = spawnSync(process.execPath, ['--experimental-test-module-mocks', import.meta.filename], {
      env,
      encoding: 'utf8',
      timeout: 15000,
    })
    assert.equal(child.status, 0, child.stdout + child.stderr)
    return
  }
  const cwd = mkdtempSync(join(tmpdir(), 'relay-action-check-'))
  t.after(() => rmSync(cwd, { recursive: true, force: true }))
  const state = { cwd, identity: 'fixture', branch: 'trunk', revision: 'a'.repeat(40) }
  t.mock.module('../server/checks/checkout.mjs', { namedExports: { checkCheckout: async () => state } })
  const { TaskChecks } = await import('../server/checks/service.mjs')
  const task = { id: 'verify', worker: 'one', status: 'waiting' }
  const project = { id: 'p', cwd, tasks: [task], workers: [{ id: 'one' }] }
  setCheckRequirement(project, task, true)
  const service = new TaskChecks({ projects: [project], log() {}, pumpAll() {} })
  t.after(() => service.close())

  const receipt = join(cwd, 'receipt')
  function configure(description, purpose = 'check') {
    const actions = {
      cleanup: { purpose: 'cleanup', command: 'printf wrong > receipt' },
      quick: { purpose, command: 'printf checked > receipt', description },
    }
    writeFileSync(join(cwd, 'relay.json'), JSON.stringify({ version: 1, actions }))
  }
  const review = async () => {
    const preview = await service.preview(project, { task: task.id })
    assert.deepEqual(
      preview.actions.map((a) => a.name),
      ['quick'],
    )
    return { task: task.id, review: preview.review, fingerprint: preview.actions[0].fingerprint }
  }
  // An ignored package.json can change behind a versioned check without changing HEAD.
  const npm = { purpose: 'check', command: 'npm run verify && npm test' }
  const manifest = (file, value) => writeFileSync(join(cwd, file), JSON.stringify(value))
  manifest('relay.json', { version: 1, actions: { smoke: npm } })
  const scripts = {
    preverify: 'printf pre',
    verify: 'printf verify',
    postverify: 'printf post',
    test: 'printf test',
  }
  for (const name of Object.keys(scripts)) {
    manifest('package.json', { scripts })
    const { review, actions } = await service.preview(project, { task: task.id })
    const [{ launch, fingerprint, steps }] = actions
    assert.equal(launch, npm.command)
    assert.deepEqual(
      steps,
      Object.entries(scripts).map(([name, command]) => ({ name, command })),
    )
    manifest('package.json', { scripts: { ...scripts, [name]: 'printf revised > receipt' } })
    await assert.rejects(service.start(project, { task: task.id, review, fingerprint }), /changed/)
  }
  assert.ok(!existsSync(receipt) && !task.checkRuns)
  rmSync(join(cwd, 'package.json'))
  configure('Quick pass')

  const old = await review()
  const all = await actionCatalog(cwd)
  const cleanup = all.actions.find((a) => a.name === 'cleanup')
  await assert.rejects(service.start(project, { ...old, fingerprint: cleanup.fingerprint }), /out of date/)
  configure('Review totals')
  await assert.rejects(service.start(project, old), /changed/)
  assert.ok(!existsSync(receipt) && !task.checkRuns)

  const approved = await review()
  const run = await service.start(project, approved)
  await service.jobs.get(cwd).done
  assert.equal(readFileSync(receipt, 'utf8'), 'checked')
  assert.equal((await service.verify(project, task, cwd)).id, run)
  assert.doesNotMatch(JSON.stringify(task), /Review totals|printf/)
  await assert.rejects(service.start(project, approved), /out of date/)
  configure('Changed description')
  assert.match((await service.verify(project, task, cwd)).reason, /changed/)
  configure('Review totals', 'dev')
  assert.deepEqual((await service.preview(project, { task: task.id })).actions, [])
  assert.match((await service.verify(project, task, cwd)).reason, /changed/)
})
