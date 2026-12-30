import assert from 'node:assert/strict'
import { execFileSync, spawn, spawnSync } from 'node:child_process'
import { once } from 'node:events'
import { createServer } from 'node:net'
import { createInterface } from 'node:readline'
import {
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import test from 'node:test'

// Build a copy in a disposable checkout. The real entry point is never copied.
test('macOS app builds without installing, waits for its child and closes only that child', (t) => {
  if (process.platform !== 'darwin' || spawnSync('/usr/bin/xcode-select', ['-p']).status !== 0)
    return t.skip('Needs macOS and Swift')
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'Relay & desktop ')))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  for (const dir of ['server', 'desktop', 'scripts', 'public', 'dist']) mkdirSync(join(root, dir))
  for (const file of [
    'package.json',
    'desktop/Relay.swift',
    'desktop/Quit.swift',
    'desktop/Server.swift',
    'desktop/watch-parent.mjs',
    'scripts/package-macos.mjs',
    'public/relay.svg',
  ])
    copyFileSync(file, join(root, file))
  const build = () =>
    execFileSync(process.execPath, ['scripts/package-macos.mjs', '--linked', 'Relay.app'], {
      cwd: root,
      stdio: 'pipe',
      env: { ...process.env, CLANG_MODULE_CACHE_PATH: join(root, 'modules') },
    })
  assert.throws(build, /npm run build first/)
  writeFileSync(join(root, 'dist/index.html'), 'fixture')
  build()
  assert.throws(build, /already exists/)
  const app = join(root, 'Relay.app')
  execFileSync('/usr/bin/codesign', ['--verify', '--strict', app])
  const info = JSON.parse(
    execFileSync('/usr/bin/plutil', ['-convert', 'json', '-o', '-', join(app, 'Contents/Info.plist')]),
  )
  assert.equal(info.RelayNode, realpathSync(process.execPath))
  assert.equal(info.RelayRoot, root)
  assert.deepEqual(info.NSAppTransportSecurity, { NSAllowsLocalNetworking: true })
  assert.ok(existsSync(join(app, 'Contents/Resources', info.CFBundleIconFile)))
  const check = join(root, 'check')
  execFileSync('/usr/bin/xcrun', [
    'swiftc',
    '-parse-as-library',
    '-module-cache-path',
    join(root, 'modules'),
    'desktop/Server.swift',
    'test/macos-lifecycle.swift',
    '-o',
    check,
  ])
  const run = (mode) =>
    execFileSync(check, [app, mode], {
      cwd: root,
      timeout: 15000,
      env: { ...process.env, PORT: '32123', NODE_OPTIONS: '--invalid-flag' },
    })
  run('files')
  const entry = join(root, 'server/index.mjs')
  writeFileSync(entry, `console.log('Relay available at http://127.0.0.1:4321'); process.exit(1)`)
  run('failed')
  writeFileSync(
    entry,
    `
    import assert from 'node:assert/strict'
    import {writeFileSync} from 'node:fs'
    assert.equal(process.env.PORT, '14321')
    assert.equal(process.env.NODE_OPTIONS, undefined)
    assert.equal(process.env.CODEX_BIN, '/fixture/custom codex')
    assert.equal(process.cwd(), ${JSON.stringify(root)})
    process.once('SIGTERM', () => {
      writeFileSync('ended', 'graceful')
      process.exit(0)
    })
    process.stdout.write('Relay available at http://127.')
    setTimeout(() => console.log('0.0.1:' + process.env.PORT), 20)
    setInterval(() => {}, 5000)
  `,
  )
  run('ready')
  assert.equal(readFileSync(join(root, 'ended'), 'utf8'), 'graceful')
})

// Exercise the shipped server and native terminal from a renamed package.
// Never open an app window, connect a provider or access the user's DB.
test(
  'portable macOS app runs after source removal and an explicit update keeps the previous copy',
  { timeout: 150000 },
  async (t) => {
    if (process.platform !== 'darwin' || spawnSync('/usr/bin/xcode-select', ['-p']).status !== 0)
      return t.skip('Needs macOS and Swift')
    const runtime = realpathSync(process.execPath)
    const linked = execFileSync('/usr/bin/otool', ['-L', runtime], { encoding: 'utf8' })
    if (
      !existsSync(join(dirname(runtime), '../LICENSE')) ||
      /\n\s+(?!\/(usr\/lib|System\/Library)\/)/.test(linked)
    )
      return t.skip('Needs the official standalone Node distribution with its license')
    const home = realpathSync(mkdtempSync(join(tmpdir(), 'Relay & moved ')))
    t.after(() => rmSync(home, { recursive: true, force: true }))
    const source = join(home, 'build')
    const app = join(home, 'Relocated.app')
    const build = (...args) =>
      execFileSync(process.execPath, ['scripts/package-macos.mjs', ...args], {
        cwd: source,
        env: { ...process.env, CLANG_MODULE_CACHE_PATH: join(home, 'modules') },
        encoding: 'utf8',
      })
    mkdirSync(source)
    for (const path of [
      'server',
      'desktop',
      'scripts/package-macos.mjs',
      'public/relay.svg',
      'package.json',
      'package-lock.json',
    ])
      cpSync(path, join(source, path), { recursive: true })
    symlinkSync(resolve('node_modules'), join(source, 'node_modules'))
    mkdirSync(join(source, 'dist/assets'), { recursive: true })
    copyFileSync('public/relay.svg', join(source, 'dist/relay.svg'))
    writeFileSync(join(source, 'dist/index.html'), 'offline build')
    writeFileSync(join(source, 'dist/assets/fixture.js'), 'fixture')
    writeFileSync(join(source, 'server/.env'), 'private')
    symlinkSync(join(source, 'server/.env'), join(source, 'server/secret.mjs'))
    const old = join(source, 'Relay.app')
    build(old)
    renameSync(old, app)
    const binary = join(app, 'Contents/Helpers/node')
    const running = spawn(binary, ['-e', 'console.log("ready"); setInterval(() => {}, 1000)'], {
      env: { HOME: home, PATH: '/usr/bin:/bin' },
    })
    const stopped = once(running, 'exit')
    try {
      await once(running.stdout, 'data')
      assert.throws(() => build('--update', app), /Quit Relay/)
    } finally {
      running.kill()
      await stopped
    }
    writeFileSync(join(source, 'dist/index.html'), 'updated build')
    const log = build('--update', app)
    const backup = /Previous app preserved at (.*)/.exec(log)[1]
    assert.equal(
      readFileSync(join(backup, 'Contents/Resources/workspace/dist/index.html'), 'utf8'),
      'offline build',
    )
    rmSync(source, { recursive: true })
    const workspace = join(app, 'Contents/Resources/workspace')
    const checker = join(home, 'check')
    execFileSync('/usr/bin/xcrun', [
      'swiftc',
      '-parse-as-library',
      '-module-cache-path',
      join(home, 'modules'),
      'desktop/Server.swift',
      'test/macos-lifecycle.swift',
      '-o',
      checker,
    ])
    execFileSync(checker, [app, 'portable'])
    execFileSync('/usr/bin/codesign', ['--verify', '--deep', '--strict', app])
    assert.equal(existsSync(join(workspace, 'server/.env')), false)
    assert.equal(existsSync(join(workspace, 'server/secret.mjs')), false)
    assert.ok(existsSync(join(workspace, 'server/phone/index.html')))
    const probe = createServer().listen(0, '127.0.0.1')
    await once(probe, 'listening')
    const port = probe.address().port
    await new Promise((resolve) => probe.close(resolve))
    const env = {
      PATH: '/usr/bin:/bin',
      HOME: home,
      CODEX_BIN: join(home, 'offline'),
      RELAY_DB: join(home, 'offline.sqlite'),
      PORT: String(port),
    }
    const result = execFileSync(
      binary,
      [
        '-e',
        `
    const pty = require('node-pty').spawn('/bin/echo',['terminal-ready'])
    pty.onData(data => process.stdout.write(data))
  `,
      ],
      { cwd: workspace, env, timeout: 15000, encoding: 'utf8' },
    )
    assert.match(result, /terminal-ready/)
    const api = execFileSync(
      binary,
      [
        '--input-type=module',
        '-e',
        `
        import { runHandler } from './server/component-api-runtime.mjs'
        const reply = await runHandler('function handle({input}){return {data: input.n + 1}}',{input:{n:41}})
        console.log(reply.data)
      `,
      ],
      { cwd: workspace, env, timeout: 15000, encoding: 'utf8' },
    )
    assert.equal(api.trim(), '42')
    const watcher = pathToFileURL(join(app, 'Contents/Resources/watch-parent.mjs')).href
    const child = spawn(binary, ['--import', watcher, join(workspace, 'server/index.mjs')], {
      cwd: home,
      env,
    })
    const exited = once(child, 'exit')
    try {
      const origin = 'http://127.0.0.1:' + port
      let line
      for await (line of createInterface({ input: child.stdout })) break
      assert.equal(line, 'Relay available at ' + origin)
      assert.equal(await (await fetch(origin)).text(), 'updated build')
      assert.equal(await (await fetch(origin + '/assets/fixture.js')).text(), 'fixture')
      assert.equal((await (await fetch(origin + '/api/state')).json()).online, false)
      child.stdin.end()
      assert.deepEqual(await exited, [0, null])
      assert.ok(existsSync(env.RELAY_DB))
    } finally {
      if (child.exitCode === null) child.kill('SIGKILL')
    }
  },
)
