import { randomUUID } from 'node:crypto'
import { createAcpHelpers } from './acp/index.mjs'
import { privateText } from '../files/private.mjs'
import { check } from '../validation.mjs'

const extra = (p) => p === 'copilot' || p === 'grok'
const label = (s) =>
  typeof s === 'string' &&
  /^[a-z][a-z0-9_-]{0,31}$/.test(s) &&
  !/^(?:sk-|gh[pousr]_|github_pat_|glpat-|xox[baprs]-)/.test(s) &&
  !privateText(s)
const wait = 'Wait for the active provider operation to finish.'

// Only local settings can enroll a profile. The database holds labels, never
// login responses. Launching a helper still requires a per-task model grant.
export function providerConnections({ db, workspace, codex, codexProfiles, addGoogle, reserved }) {
  const helpers = workspace.subagents
  helpers.setup = { codex: codexProfiles.enabled, gemini: !!addGoogle }
  const directory = helpers.connectedHelpers
  let pending
  const key = (provider, name) => provider + ':' + name
  db.exec(
    'CREATE TABLE IF NOT EXISTS helper_connections(provider TEXT NOT NULL, name TEXT NOT NULL, PRIMARY KEY(provider,name))',
  )
  function setup(provider, name) {
    const adapter = createAcpHelpers([provider], process.env, name)
    return { provider, adapter, row: adapter.rows[0], revision: randomUUID() }
  }
  for (const { provider, name } of db
    .prepare('SELECT provider, name FROM helper_connections ORDER BY rowid LIMIT 40')
    .all()) {
    if (extra(provider) && label(name)) directory.set(key(provider, name), setup(provider, name))
  }

  async function change({ action, provider, name }, signal) {
    const google = helpers.google.map(({ profile }) => ({ name: profile.accountId, home: profile.home }))
    if (provider === 'codex') {
      check(action === 'connect' && codexProfiles.enabled, 'Codex profiles are configured by this host.')
      await codexProfiles.login(codex, name, signal, [...reserved, ...google])
      return { state: 'Signed in' }
    }
    if (provider === 'gemini') {
      check(action === 'connect' && addGoogle, 'Google profiles are configured by this host.')
      check(
        !google.some((x) => x.name === name),
        'Choose the existing Google account or add a different label.',
      )
      const profile = addGoogle(name, [...reserved, ...codexProfiles.accounts])
      const row = { profile, state: 'Sign in required', models: [] }
      helpers.google.push(row)
      await helpers.login(name, signal)
      return { state: row.state }
    }
    check(extra(provider), 'Choose a supported provider.')
    const id = key(provider, name)
    let entry = directory.get(id)
    if (action === 'disconnect') {
      check(entry, 'Profile unavailable.')
      db.prepare('DELETE FROM helper_connections WHERE provider=? AND name=?').run(provider, name)
      directory.delete(id)
      await entry.adapter.close()
      return { state: 'Disconnected' }
    }
    check(action === 'connect' || action === 'refresh', 'Choose a profile action.')
    if (!entry) {
      check(
        action === 'connect' && directory.size < 40,
        'Check the profile label or remove an unused connection.',
      )
      entry = setup(provider, name)
      db.prepare('INSERT INTO helper_connections(provider,name) VALUES(?,?)').run(provider, name)
      directory.set(id, entry)
      workspace.changed()
    }
    const { adapter, row } = entry
    await adapter.refresh(workspace.projects)
    if (action === 'connect' && row.state === 'Sign in required' && !signal.aborted) {
      const cancel = () => adapter.cancelLogin(provider)
      signal.addEventListener('abort', cancel, { once: true })
      try {
        const result = adapter.login(provider, workspace.projects)
        workspace.changed()
        await result
      } finally {
        signal.removeEventListener('abort', cancel)
      }
    }
    return { state: row.state }
  }

  return async (body, signal) => {
    check(
      body &&
        typeof body === 'object' &&
        !Array.isArray(body) &&
        Object.keys(body).every((k) => ['action', 'provider', 'name'].includes(k)),
      'Invalid provider request.',
    )
    check(!signal.aborted && typeof body.provider === 'string', 'Invalid provider request.')
    check(label(body.name), 'Use a short lowercase profile label without personal details.')
    check(!pending && !helpers.loading && !helpers.signingIn && !helpers.closing && !helpers.jobs.size, wait)
    pending = true
    try {
      return await change(body, signal)
    } finally {
      pending = false
      if (!helpers.closing) workspace.changed()
    }
  }
}
