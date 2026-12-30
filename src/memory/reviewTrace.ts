import { deskRequest } from '../desks/data'

// Only called after the review decision. Losing this optional receipt
// must never replay the edit, delay a save or block navigation.
export function reviewTrace(
  space: string,
  id: string | undefined,
  outcome: 'applied' | 'undone' | 'dismissed',
  count = 0,
  revision = 0,
  project?: string,
) {
  if (typeof id === 'string')
    void deskRequest('/traces', { space, action: 'review', id, outcome, count, revision, project }).catch(
      () => {},
    )
}

export function tracePaneUndo(space: string, project: string, revision: number, partial: boolean) {
  void deskRequest('/traces', { space, action: 'undoPane', revision, project, partial }).catch(() => {})
}
