import { execFileSync } from 'node:child_process'
import { mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { devNull, tmpdir } from 'node:os'
import { join } from 'node:path'

// Dispatch verifies a real Git root. Keep the caller's checkout and any
// inherited Git directory, templates or custom config out of the fixture.
export function temporaryRepository(t) {
  const cwd = realpathSync(mkdtempSync(join(tmpdir(), 'relay-fixture-')))
  t.after(() => rmSync(cwd, { recursive: true, force: true }))
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('GIT_')))
  execFileSync('git', ['init', '--quiet', '--template=', '-b', 'main'], {
    cwd,
    env: { ...env, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: devNull },
  })
  return cwd
}
