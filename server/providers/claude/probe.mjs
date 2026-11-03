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
        cwd: env.CLAUDE_CODE_SAFE_MODE ? env.CLAUDE_CONFIG_DIR : env.HOME,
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
function nativeAuth({ code, stdout }, configDir, onIdentity) {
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
  onIdentity?.(row.email, row.orgId, row.subscriptionType)
  return 'signed-in'
}

export async function checkClaudeStatus(executable, env, timeoutMs, bare = false, onIdentity) {
  const result = await probe(executable, env, timeoutMs, ['--version'])
  // Never mistake a wrapper's failed version diagnostic for a usable CLI.
  if (result.code !== 0) return { version: null, status: result.code === 'ENOENT' ? 'missing' : 'unknown' }
  const version =
    (result.stdout + '\n' + result.stderr).trim().match(/^v?(\d+\.\d+\.\d+)(?: \(Claude Code\))?$/)?.[1] ??
    null
  if (!supportsSafeMode(version, bare)) return { version, status: 'unsupported-version' }
  // Automated dispatch uses only a locally validated API key and --bare. Never
  // query a subscription login or send the key to a diagnostic subprocess.
  // As with the native status probe, this does not test remote access.
  if (bare) return { version, status: 'signed-in' }
  const auth = await probe(executable, env, timeoutMs, ['auth', 'status'])
  return { version, status: nativeAuth(auth, env.CLAUDE_CONFIG_DIR, onIdentity) }
}
