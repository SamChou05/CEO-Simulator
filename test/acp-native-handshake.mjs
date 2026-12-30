// Optional signed-out smoke check. Provide trusted absolute executable paths in
// RELAY_COPILOT_BIN and RELAY_GROK_BIN. Both clients use disposable private
// profiles. No login requests, prompts or user files are sent to either CLI.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { inEmptyDirectory } from '../server/providers/antigravity/profiles.mjs'
import { localProfile } from '../server/providers/acp/profile.mjs'
import { acpSession } from '../server/providers/acp/session.mjs'

for (const provider of ['copilot', 'grok']) {
  const variable = 'RELAY_' + provider.toUpperCase() + '_BIN'
  const executable = process.env[variable]
  test(
    provider + ' accepts ACP initialization and refuses a signed-out session',
    {
      skip: executable ? false : 'Set ' + variable + ' to a trusted executable.',
    },
    async (t) => {
      const HOME = realpathSync(mkdtempSync(join(tmpdir(), 'relay-acp-native-')))
      t.after(() => rmSync(HOME, { recursive: true, force: true, maxRetries: 4 }))
      const local = localProfile(provider, 'trial', { HOME, [variable]: executable })
      assert.equal(local.binding, undefined)
      const help = execFileSync(local.executable, ['login', '--help'], {
        cwd: HOME,
        env: local.env,
        encoding: 'utf8',
        timeout: 15000,
        stdio: ['ignore', 'pipe', 'ignore'],
      })
      assert.ok(help.includes(local.login[1]), 'Browser sign-in flag is supported')
      await assert.rejects(
        inEmptyDirectory([], (cwd) => acpSession(provider, local, cwd, t.signal)),
        { code: 'authentication_required' },
      )
    },
  )
}
