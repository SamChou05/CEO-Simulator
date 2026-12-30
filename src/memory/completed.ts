import { deskRequest } from '../desks/data'

type Workflow = 'pane' | 'today' | 'linked'
type Action = 'compare' | 'revise' | 'review' | 'save' | 'group' | 'inspect' | 'draft'

// Called only after a durable action. A local observation never includes the
// prompt, answer, document, client name, workspace title or provider account.
export async function completed(space: string, kind: Workflow, revision: number, sequence: Action[]) {
  try {
    const { result } = await deskRequest('/memory', { space, action: 'status' })
    if (result?.contribute !== true) return
    await deskRequest('/memory', {
      space,
      action: 'completed',
      source: { space, kind, id: crypto.randomUUID(), revision },
      sequence,
    })
  } catch {
    // Optional learning must never fail or replay the original operation.
  }
}
