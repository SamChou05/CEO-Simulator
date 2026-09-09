import { isAbsolute } from 'node:path'
import { proposalSchema } from './proposals.mjs'

const exact = (o, keys) =>
  o &&
  typeof o === 'object' &&
  !Array.isArray(o) &&
  Object.keys(o).length === keys.length &&
  keys.every((key) => Object.hasOwn(o, key))

function validApproval(policy) {
  if (['never', 'on-request', 'untrusted'].includes(policy)) return true
  const fields = ['sandbox_approval', 'rules', 'skill_approval', 'request_permissions', 'mcp_elicitations']
  return (
    exact(policy, ['granular']) &&
    exact(policy.granular, fields) &&
    fields.every((key) => typeof policy.granular[key] === 'boolean')
  )
}

function validSandbox(sandbox, profile) {
  if (typeof sandbox?.networkAccess !== 'boolean') return false
  // A custom profile can have restrictions that the legacy sandbox field
  // cannot express. Never turn it into a broader policy on restoration.
  if (profile != null) {
    const builtin = sandbox.type === 'readOnly' ? ':read-only' : ':workspace'
    if (!exact(profile, ['id', 'extends']) || profile.id !== builtin || profile.extends !== null) return false
  }
  if (sandbox.type === 'readOnly') return exact(sandbox, ['type', 'networkAccess'])
  return (
    sandbox.type === 'workspaceWrite' &&
    exact(sandbox, ['type', 'networkAccess', 'writableRoots', 'excludeTmpdirEnvVar', 'excludeSlashTmp']) &&
    typeof sandbox.excludeTmpdirEnvVar === 'boolean' &&
    typeof sandbox.excludeSlashTmp === 'boolean' &&
    Array.isArray(sandbox.writableRoots) &&
    sandbox.writableRoots.every(
      (root) => typeof root === 'string' && isAbsolute(root) && !root.includes('\0'),
    )
  )
}

// sandboxPolicy and approvalPolicy stick to the loaded Codex thread. A
// fresh connection must learn its own baseline from start, fork or resume.
export class Planning {
  #threads = new Map()

  clear(matches = () => true) {
    for (const id of this.#threads.keys()) if (matches(id)) this.#threads.delete(id)
  }

  capture(codexId, response) {
    // A resume in the same process may echo the interrupted plan's settings.
    if (this.#threads.get(codexId)?.dirty) return
    const { thread, sandbox, activePermissionProfile, approvalPolicy, approvalsReviewer } = response ?? {}
    if (
      typeof codexId !== 'string' ||
      !codexId.trim() ||
      thread?.id !== codexId ||
      !validSandbox(sandbox, activePermissionProfile) ||
      !validApproval(approvalPolicy) ||
      !['user', 'auto_review', 'guardian_subagent'].includes(approvalsReviewer)
    ) {
      this.#threads.delete(codexId)
      return
    }
    const base = structuredClone({ sandboxPolicy: sandbox, approvalPolicy, approvalsReviewer })
    this.#threads.set(codexId, { base })
  }

  forTurn(codexId, task) {
    const state = this.#threads.get(codexId)
    if (task?.planOnly) {
      if (!state)
        throw new Error('Cannot verify this thread’s sandbox and approval policy for safe planning.')
      // Even a timeout or rejected start might have applied the overrides.
      state.dirty = true
      delete state.pending
      return {
        sandboxPolicy: { type: 'readOnly', networkAccess: false },
        approvalPolicy: 'never',
        outputSchema: proposalSchema,
      }
    }
    if (!state?.dirty) return {}
    const settings = structuredClone(state.base)
    state.pending = { task, settings }
    return settings
  }

  // The exact settings object distinguishes a late acknowledgement from a
  // newer retry of the same task, or two task-less peer deliveries.
  accepted(codexId, task, settings) {
    const state = this.#threads.get(codexId)
    const pending = state?.pending
    if (!pending || pending.task !== task || (settings !== undefined && pending.settings !== settings)) return
    state.dirty = false
    delete state.pending
  }
}
