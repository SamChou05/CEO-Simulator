import { randomUUID } from 'node:crypto'
import { privateText } from '../../files/private.mjs'
import { inEmptyDirectory } from '../antigravity/profiles.mjs'
import { browserLogin, localProfile } from './profile.mjs'
import { acpSession } from './session.mjs'

// Host-only manager. Route grants use an opaque generation, never a profile
// path, raw error string or an account identifier reported by the provider.
export function createAcpHelpers(enabled = [], env = process.env, name = 'default') {
  if (
    !Array.isArray(enabled) ||
    new Set(enabled).size !== enabled.length ||
    !enabled.every((id) => ['copilot', 'grok'].includes(id)) ||
    typeof name !== 'string' ||
    !/^[a-z][a-z0-9_-]{0,31}$/.test(name) ||
    name.startsWith('sk-')
  )
    throw new Error('Invalid ACP profile.')
  const rows = enabled.map((provider) => ({
    provider,
    id: 'acp-' + provider + '-' + name,
    name,
    models: [],
    state: 'Checking',
    generation: randomUUID(),
  }))
  let closed = false
  const bindings = new Map()
  const active = new Map()
  const logins = new Map()
  const profile = (row) => localProfile(row.provider, name, env)
  function invalidate(row, state) {
    bindings.delete(row)
    row.models = []
    row.generation = randomUUID()
    row.state = state
  }
  function failure(row, error) {
    invalidate(
      row,
      error?.code === 'missing'
        ? 'Install CLI'
        : error?.code === 'authentication_required'
          ? 'Sign in required'
          : 'Check CLI and profile',
    )
  }
  async function discover(row, projects) {
    if (closed || logins.has(row) || active.has(row)) return
    const controller = new AbortController()
    active.set(row, controller)
    try {
      const local = profile(row)
      if (!local.binding) return invalidate(row, 'Sign in required')
      const models = await inEmptyDirectory(projects, (cwd) =>
        acpSession(row.provider, local, cwd, controller.signal),
      )
      if (closed || profile(row).binding !== local.binding) throw new Error()
      if (!models.length) return invalidate(row, 'No models')
      if (bindings.get(row) !== local.binding) row.generation = randomUUID()
      bindings.set(row, local.binding)
      row.models = models
      row.state = 'Ready'
    } catch (error) {
      failure(row, error)
    } finally {
      active.delete(row)
    }
  }
  return {
    rows,
    refresh: (projects = []) => Promise.all(rows.map((row) => discover(row, projects))),
    async login(provider, projects = []) {
      const row = rows.find((r) => r.provider === provider)
      if (!row || closed || active.has(row))
        throw new Error('Wait for the active provider request to finish.')
      invalidate(row, 'Signing in')
      const controller = new AbortController()
      logins.set(row, controller)
      active.set(row, controller)
      try {
        await inEmptyDirectory(projects, (cwd) =>
          browserLogin(() => profile(row), cwd, controller.signal, env),
        )
      } catch (error) {
        failure(row, error)
        if (controller.signal.aborted) row.state = 'Sign in required'
        throw new Error('Sign-in did not complete. Check the CLI and try again.')
      } finally {
        active.delete(row)
        logins.delete(row)
      }
      row.state = 'Checking'
      await discover(row, projects)
    },
    cancelLogin(provider) {
      logins.get(rows.find((r) => r.provider === provider))?.abort()
    },
    async answer(row, projects, { model, prompt, job, confirm }) {
      if (
        closed ||
        !rows.includes(row) ||
        row.state !== 'Ready' ||
        !row.models.some((item) => item.id === model) ||
        typeof prompt !== 'string' ||
        !prompt.trim() ||
        prompt.length > 32000 ||
        prompt.trim().startsWith('/') ||
        privateText(prompt)
      )
        throw new Error('Check the selected profile, model and brief.')
      if (active.has(row)) throw new Error('Wait for the active provider request to finish.')
      const controller = new AbortController()
      active.set(row, controller)
      job.cancel = () => controller.abort()
      const verify = () => {
        controller.signal.throwIfAborted()
        const local = profile(row)
        if (!local.binding || local.binding !== bindings.get(row)) throw new Error()
        return local
      }
      try {
        const result = await inEmptyDirectory(projects, (cwd) =>
          acpSession(row.provider, verify(), cwd, controller.signal, {
            model,
            prompt,
            confirm: () => {
              verify()
              confirm()
            },
          }),
        )
        verify()
        return result
      } catch (error) {
        if (!controller.signal.aborted) failure(row, error)
        throw new Error('The selected ACP profile did not confirm an answer.')
      } finally {
        active.delete(row)
      }
    },
    close() {
      closed = true
      for (const controller of active.values()) controller.abort()
      for (const row of rows) invalidate(row, 'Closed')
    },
  }
}
