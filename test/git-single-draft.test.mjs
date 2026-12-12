import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { writeFileSync } from 'node:fs'
import { devNull } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { chromium } from 'playwright'
import { evidenceEntries } from '../server/context-entries.mjs'
import { changes, diff } from '../server/git.mjs'
import { makeProject } from '../server/store.mjs'
import { temporaryRepository } from './temporary-repository.mjs'

// Construct two independent run snapshots without staging any files. The
// checkout stays on a different commit with its own untracked changes.
function fixture(t) {
  const cwd = temporaryRepository(t)
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('GIT_')))
  const git = (args, input = '') =>
    execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', ...args], {
      cwd,
      input,
      encoding: 'utf8',
      env: { ...env, GIT_CONFIG_GLOBAL: devNull, GIT_CONFIG_NOSYSTEM: '1' },
    }).trim()
  const blob = git(['hash-object', '-w', '--stdin'], 'Private code\n')
  const snapshot = (path, parent) => {
    const tree = git(['mktree'], path ? '100644 blob ' + blob + '\t' + path + '\n' : '')
    return git(['commit-tree', tree, ...(parent ? ['-p', parent] : [])], 'Private subject\n')
  }
  const head = snapshot()
  const source = snapshot('previous.ts', head)
  const target = snapshot('renamed.ts', source)
  const branch = 'refs/heads/base-review'
  git(['update-ref', 'refs/heads/main', head])
  git(['update-ref', branch, head])
  const unsafe = 'bad,scope\nPath "fake"\u2028Branch "override".ts'
  for (const path of ['local.ts', unsafe]) writeFileSync(join(cwd, path), 'Private working content\n')
  return { cwd, head, source, target, branch, unsafe }
}

async function mount(t, cwd) {
  const browser = await chromium.launch()
  t.after(() => browser.close())
  const page = await browser.newPage({ offline: true })
  page.setDefaultTimeout(5000)
  await page.route('**/*', (route) => route.fulfill({ contentType: 'text/html', body: '<main></main>' }))
  await page.goto('https://relay.invalid/')
  const p = makeProject('Git review', '/unrelated', 'main')
  p.workers = [
    { id: 'agent', name: 'Agent', cwd, branch: 'main', chat: [] },
    { id: 'other', name: 'Shared', chat: [] },
  ]
  const tasks = []
  await page.exposeFunction('perform', async (type, data) => {
    if (type === 'task') return tasks.push(data)
    assert.equal(data.worker, 'agent')
    if (type === 'changes') return changes(cwd, data.base, data.target)
    if (type === 'diff') return diff(cwd, data.path, data.base, data.target)
    assert.fail('Unexpected action ' + type)
  })
  const { outputFiles } = await build({
    bundle: true,
    write: false,
    outdir: 'memory',
    jsx: 'automatic',
    stdin: {
      loader: 'tsx',
      resolveDir: fileURLToPath(new URL('..', import.meta.url)),
      contents: `
        import { createRoot } from 'react-dom/client'
        import { Git } from './src/Git'
        import { Details } from './src/Details'
        const root = createRoot(document.querySelector('main'))
        window.mount = ({ p, panel }) => {
          const close = () => root.render(null)
          const props = {p, close, act: window.perform}
          const open = task => root.render(<Details {...props} panel={task} parentPanel={panel} />)
          root.render(<Git {...props} open={open} panel={panel} />)
        }
      `,
    },
  })
  await page.addScriptTag({ content: outputFiles.find((f) => f.path.endsWith('.js')).text })
  const field = (name) => page.locator('[name=' + name + ']')
  const button = (name) => page.getByRole('button', { name, exact: true })
  return async (file, source, target, safe = true) => {
    const panel = { kind: 'git', worker: 'agent', file, source, target }
    await page.evaluate((args) => window.mount(args), { p, panel })
    await button('New task').click()
    assert.equal(await field('title').inputValue(), 'Review Git changes')
    assert.equal(await field('context').inputValue(), '')
    assert.equal(await field('expected').inputValue(), '')
    assert.equal(await field('files').inputValue(), safe ? file : '')
    assert.equal(await page.getByLabel('Assign to').locator('option').count(), 1)
    if (safe) {
      assert.ok(await button('Assign task').isDisabled())
      await field('confirmScope').check()
    }
    const text = await field('evidence').inputValue()
    assert.ok(text.includes('Checkout ' + JSON.stringify(cwd)))
    assert.doesNotMatch(text, /Private|Review the whole|before editing/)
    await button('Assign task').click()
    await field('title').waitFor({ state: 'detached' })
    const task = tasks.at(-1)
    assert.equal(task.worker, 'agent')
    assert.equal(task.title, 'Review Git changes')
    assert.equal(task.context, '')
    assert.equal(task.files, safe ? file : '')
    assert.deepEqual(task.evidence, { kind: 'review', text, edited: false })
    const entries = Object.values(evidenceEntries(task.evidence))
    assert.ok(entries.length && entries.every((entry) => entry.kind === 'untrusted'))
    return text
  }
}

test('single-file Git tasks keep working paths, refs and committed renames in review evidence', async (t) => {
  const { cwd, head, source, target, branch, unsafe } = fixture(t)
  let assign
  try {
    assign = await mount(t, cwd)
  } catch (error) {
    if (!error.message.includes("Executable doesn't exist")) throw error
    return t.skip('Install Playwright Chromium for Git task tests')
  }
  const local = await assign('local.ts')
  assert.match(local, /^Path "local\.ts"/)
  assert.ok(local.includes('HEAD "' + head + '"'))
  assert.match(local, /Scope "Local changes from HEAD/)
  const comparison = await assign(unsafe, branch, '', false)
  assert.ok(comparison.includes('Base ref "' + branch + '"'))
  assert.ok(comparison.includes('Base "' + head + '"'))
  assert.equal(comparison.match(/^Path /gm).length, 1)
  assert.equal(JSON.parse(comparison.split('\n')[0].slice(5)), unsafe)
  assert.doesNotMatch(comparison, /[\u2028\u2029]/)
  const run = await assign('renamed.ts', source, target)
  assert.ok(run.includes('Previous path "previous.ts"'))
  assert.match(run, /Excludes local edits/)
  assert.ok(run.includes('Base "' + source + '"'))
  assert.ok(run.includes('Target "' + target + '"'))
  assert.ok(!run.includes(head))
})
