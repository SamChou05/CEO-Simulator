// Adapted from T3 Code, Copyright (c) 2026 T3 Tools Inc. See NOTICE.md.
import { execFile } from 'node:child_process'
import { supportsSafeMode } from './stream.mjs'

// Probe the configured binary in its private home, without a project, prompt,
// inherited environment or stdin. Never propagate the output or execFile error.
function probe(executable, env, timeoutMs, args) {
  return new Promise((resolve) => {
    const child = execFile(
      executable,
      args,
      {
        cwd: env.HOME,
        env,
        timeout: Math.min(timeoutMs, 20_000),
        killSignal: 'SIGKILL',
        maxBuffer: 16_384,
        windowsHide: true,
      },
      (error, stdout, stderr) => resolve({ code: error ? error.code : 0, stdout, stderr }),
    )
    child.stdin?.end()
  })
}

// The native CLI reports authMethod rather than the SDK's tokenSource.
// Only recognize a direct subscription login. A successful exit alone is insufficient.
function nativeAuth({ code, stdout }, configDir) {
  let row
  try {
    row = JSON.parse(stdout)
  } catch {
    return 'unknown'
  }
  const signedOut = code === 1 && row?.loggedIn === false
  if (!signedOut && (code !== 0 || row?.loggedIn !== true)) return 'unknown'
  if (row.configDirectory !== undefined && row.configDirectory !== configDir) return 'config-mismatch'
  if (signedOut) return 'signed-out'
  if (
    row.authMethod !== 'claude.ai' ||
    row.apiProvider !== 'firstParty' ||
    (row.apiKeySource != null && row.apiKeySource !== 'none')
  )
    return 'unsupported-auth'
  return 'signed-in'
}

export async function checkClaudeStatus(executable, env, timeoutMs) {
  const result = await probe(executable, env, timeoutMs, ['--version'])
  // Never mistake a wrapper's failed version diagnostic for a usable CLI.
  if (result.code !== 0) return { version: null, status: result.code === 'ENOENT' ? 'missing' : 'unknown' }
  const version =
    (result.stdout + '\n' + result.stderr).trim().match(/^v?(\d+\.\d+\.\d+)(?: \(Claude Code\))?$/)?.[1] ??
    null
  if (!supportsSafeMode(version)) return { version, status: 'unsupported-version' }
  const auth = await probe(executable, env, timeoutMs, ['auth', 'status'])
  return { version, status: nativeAuth(auth, env.CLAUDE_CONFIG_DIR) }
}
