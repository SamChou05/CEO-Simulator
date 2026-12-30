import { noCheckout, withoutCheckout } from '../../server/agent-modules.mjs'
/**
 * @typedef {import('./presets.mjs').DraftRole} DraftRole
 * @typedef {import('../types').Project} Project
 * @typedef {import('../types').Action} Action
 * @typedef {{status:'pending'|'creating'|'created'|'failed', id?:string, error?:string}} Creation
 */

/**
 * Send only new-agent fields, even when the preset came from an existing worker.
 * @param {DraftRole} member
 * @param {Project} p
 */
export function workerPayload(member, p) {
  const fields = {
    name: member.name.trim(),
    role: member.role.trim(),
    instructions: member.instructions.trim(),
    ...(p.noRepository && member.provider !== 'claude'
      ? { modules: withoutCheckout(member.modules) }
      : member.modules && { modules: member.modules }),
    skin: member.skin,
    lead: member.lead,
    // Hold the approved lead ID across the entire batch, including worktree preparation.
    ...(member.lead && { expectedLeadId: p.workers?.find((w) => w.lead && !w.archived)?.id ?? null }),
  }
  if (p.demo) return fields
  return {
    ...fields,
    ...(member.accountId !== undefined && { accountId: member.accountId }),
    ...(member.provider === 'claude' && { expectedProvider: 'claude', receiveDelegation: false }),
    model: member.model.trim(),
    effort: member.effort.trim(),
    isolated: p.noRepository || noCheckout(member) ? false : (member.isolated ?? p.isolated ?? false),
  }
}

/**
 * Accept only the validated, still outstanding members from the preview.
 * Creating a lead demotes the existing one, so make that the last request.
 * Progress and results use the original preview order.
 * @param {DraftRole[]} members
 * @param {Project} p
 * @param {Action} act
 * @param {(index:number, state:Creation) => void} [onChange]
 * @param {() => boolean} [shouldContinue]
 * @returns {Promise<Creation[]>}
 */
export async function createMembers(members, p, act, onChange, shouldContinue) {
  /** @type {Creation[]} */
  const states = members.map(() => ({ status: 'pending' }))
  const queue = members.map((member, index) => ({ index, payload: workerPayload(member, p) }))
  queue.sort((a, b) => Number(a.payload.lead) - Number(b.payload.lead))

  for (const { index, payload } of queue) {
    if (shouldContinue && !shouldContinue()) break
    states[index] = { status: 'creating' }
    onChange?.(index, states[index])
    try {
      const id = await act('worker', payload)
      if (typeof id !== 'string' || !id.trim()) throw new Error('Relay did not confirm the new agent.')
      states[index] = { status: 'created', id }
    } catch (error) {
      const message = error instanceof Error ? error.message : typeof error === 'string' ? error : ''
      states[index] = { status: 'failed', error: message || 'Could not create this agent.' }
    }
    onChange?.(index, states[index])
    if (states[index].status === 'failed') break
  }
  return states
}
