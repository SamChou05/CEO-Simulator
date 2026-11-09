import type { Operation } from '../../server/component-contract.mjs'
import { validApi, validApiInput, type ApiDefinition } from '../../server/component-api-spec.mjs'
import type { Account, Project } from '../types'
import { newIntentKey } from '../useIntentKey'
import type { ComponentSource, OperationResult } from './componentData'

export function changesRosterOrQueue(operation: Operation) {
  return operation.kind === 'launchAgent' || operation.kind === 'createTask'
}

export const operationLabels = {
  api: 'Run a generated API',
  readFile: 'Read a file',
  gitDiff: 'Read Git changes',
  githubIssues: 'Read GitHub issues and pull requests',
  createTask: 'Create a task',
  launchAgent: 'Add a Codex agent',
} satisfies Record<Operation['kind'], string>

const resourceLabels = {
  fileIndex: 'Read project file names',
  gitHistory: 'Read Git history',
  store: 'Read and write this API’s project data',
} satisfies Record<ApiDefinition['resources'][number], string>

export function apiScope(api: ApiDefinition) {
  const access = api.resources.map((resource) => resourceLabels[resource])
  if (api.files.length) access.push('Read ' + api.files.map((path) => JSON.stringify(path)).join(', '))
  return access.join(' · ') || 'Input only'
}

// Build both the review and the address sent to the server from the same
// host snapshot. The guest does not supply a project, account or review token.
export function reviewTarget(
  operation: Operation,
  p: Project,
  component: ComponentSource,
  accounts?: Account[],
  expectedRepo?: string,
) {
  if (p.activityStale || p.storageHold) return
  const fields: [string, string][] = []
  let expectedTaskOwner: string | undefined
  let expectedIsolated: boolean | undefined
  let api: ApiDefinition | undefined
  let explanation: string
  switch (operation.kind) {
    case 'api': {
      const matches = component.apis?.filter((item) => item.id === operation.id)
      if (matches?.length !== 1 || !component.permissions?.includes('api')) return
      api = matches[0]
      if (
        !validApi(api) ||
        !validApiInput(api, operation.input) ||
        (p.demo && api.resources.includes('gitHistory'))
      )
        return
      fields.push(
        ['API', component.id + ' / ' + api.id],
        ['Access', apiScope(api)],
        ['Arguments', JSON.stringify(operation.input, null, 2)],
      )
      explanation = api.resources.includes('store')
        ? 'Run this handler once on the Relay host. It can replace saved data for this API in this project. Undoing the design won’t undo those changes.'
        : 'Run this handler once on the Relay host and share its result with this component in this window.'
      break
    }
    case 'readFile':
      fields.push(['File', operation.path])
      explanation = 'Share a text preview of this file with the component in this window.'
      break
    case 'gitDiff':
      fields.push(['Changes', operation.path || 'Entire checkout'])
      explanation = 'Share a filtered Git diff with the component in this window.'
      break
    case 'githubIssues':
      if (p.demo || !expectedRepo) return
      fields.push(['GitHub origin', 'github.com/' + expectedRepo])
      explanation =
        'Use the connected GitHub account to share open issues and pull requests with this component in this window.'
      break
    case 'createTask': {
      const matches = p.workers.filter((w) => w.id === operation.worker)
      const owner = matches[0]
      if (
        matches.length !== 1 ||
        owner.provider === 'claude' ||
        owner.archived ||
        (!p.demo && !owner.missionVersion)
      )
        return
      const accountId = owner.accountId ?? 'default'
      const account = accounts?.find((a) => a.id === accountId)
      fields.push(
        ['Task', operation.title],
        ['Agent', owner.name + ' · ' + owner.role],
        ['Agent ID', owner.id],
      )
      if (!p.demo) {
        fields.push([
          'Account',
          'Codex · ' + (account?.name ?? (accountId === 'default' ? 'Default' : accountId)),
        ])
        if (owner.cwd && owner.cwd !== p.cwd) fields.push(['Agent checkout', owner.cwd])
        if (owner.branch && owner.branch !== p.branch) fields.push(['Agent branch', owner.branch])
        expectedTaskOwner = owner.missionVersion
      }
      explanation = p.demo
        ? 'Add this task to the demo project.'
        : 'Queue this assignment for the agent. It may start immediately, use provider credits and modify the checkout.'
      break
    }
    case 'launchAgent':
      expectedIsolated = !!p.isolated
      fields.push(['Name', operation.name], ['Role', operation.role])
      if (!p.demo)
        fields.push(['Account', 'Codex · ' + (accounts?.find((a) => a.id === 'default')?.name ?? 'Default')])
      explanation = p.demo
        ? 'Add this agent to the demo project.'
        : expectedIsolated
          ? 'Create a new agent and an isolated checkout. No assignment will start.'
          : 'Add an agent in the project checkout. No assignment will start.'
  }
  fields.push(['Project', p.name])
  if (p.cwd) fields.push(['Repository', p.cwd])
  if (p.branch) fields.push(['Branch', p.branch])
  return {
    fields,
    explanation,
    body: {
      project: p.id,
      operation,
      expectedTaskOwner,
      expectedIsolated,
      expectedRepo,
      api,
      component: api ? component.id : undefined,
    },
  }
}

export type Target = NonNullable<ReturnType<typeof reviewTarget>>

// Local Git metadata only. The guest never sees this response, and the
// server verifies this exact origin again before querying GitHub.
export async function reviewOrigin(project: string, signal: AbortSignal): Promise<string | undefined> {
  try {
    const response = await fetch('/api/component-origin', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ project }),
      signal,
    })
    if (!response.ok) return
    const { repo } = await response.json()
    if (typeof repo === 'string' && repo) return repo
  } catch {
    return undefined
  }
}

export const denied = (error: string): OperationResult => ({ ok: false, error })
export async function perform(target: Target, signal: AbortSignal): Promise<OperationResult> {
  const { operation } = target.body
  try {
    signal.throwIfAborted()
    const response = await fetch(operation.kind === 'api' ? '/api/component-api' : '/api/component-action', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...target.body, key: newIntentKey() }),
      signal,
    })
    const reply = await response.json()
    if (!response.ok && typeof reply?.error === 'string') return denied(reply.error.slice(0, 350))
    if (!response.ok || !reply?.result || typeof reply.result !== 'object') throw new Error('Invalid result')
    return { ok: true, data: reply.result }
  } catch {
    // A lost acknowledgement need not mean a failed write. Never replay it.
    return denied(
      target.body.api?.resources.includes('store')
        ? 'Could not confirm the update. Check this API’s saved data before trying again.'
        : changesRosterOrQueue(operation)
          ? 'Could not confirm this change. Check the project before trying again.'
          : 'Could not confirm the read.',
    )
  }
}
