import type { Panel } from './types'

export type Anchor = {
  path: string
  number: number
  side: 'base' | 'current'
  text: string
  previousPath?: string
}
export type Note = Anchor & { id: string; comment: string; scope: string }

export function groupNotes(notes: readonly Note[]) {
  const groups = new Map<string, Note[]>()
  for (const note of notes) {
    const group = groups.get(note.scope)
    if (group) group.push(note)
    else groups.set(note.scope, [note])
  }
  return [...groups]
}

// File scope splits on commas and newlines and trims each entry. Never
// rewrite an ambiguous name into a different path or several assignments.
export function safeReviewPath(path: string) {
  return (
    path.length <= 4096 &&
    !/^[a-z]:/i.test(path) &&
    !/[,\\\p{Cc}\p{Cf}\p{Cs}\u2028\u2029\ufffd]/u.test(path) &&
    path.split('/').every((part) => part && part === part.trim() && part !== '.' && part !== '..')
  )
}

// A single quoted line per field keeps embedded newlines from creating
// extra comment headings inside the editable reference.
export function quote(value: string) {
  return JSON.stringify(value).replace(
    /[\x7f-\x9f\u2028\u2029\p{Bidi_Control}]/gu,
    (c) => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0'),
  )
}

function checkoutDetails(key: string) {
  // Git.tsx scopes saved comments by project, checkout, agent and refs.
  // Only the checkout and refs belong in the reference.
  const prefix = 'relay:review:'
  if (!key.startsWith(prefix)) return []
  try {
    const parts = JSON.parse(key.slice(prefix.length))
    if (!Array.isArray(parts) || parts.length !== 6) return []
    const [, checkout, , branch, base, target] = parts
    return Object.entries({ Checkout: checkout, Branch: branch, Base: base, Target: target })
      .filter(([, value]) => typeof value === 'string' && value)
      .map(([label, value]) => label + ' ' + quote(value))
  } catch {
    return []
  }
}

export function gitReviewDraft(key: string, notes: readonly Note[], worker?: string): Panel | undefined {
  if (!notes.length) return
  const files = [...new Set(notes.map((note) => note.path).filter(safeReviewPath))]
  const comments: string[] = []
  const reference = [checkoutDetails(key).join('\n')]
  for (const [scope, group] of groupNotes(notes)) {
    reference.push('Scope ' + quote(scope))
    for (const note of group) {
      const label = 'Comment ' + (comments.length + 1)
      comments.push(label + '\n' + note.comment)
      reference.push(
        [
          label,
          'Path ' + quote(note.path),
          ...(note.previousPath ? ['Previous path ' + quote(note.previousPath)] : []),
          'Line ' + note.number + ' (' + note.side + ')',
          // Match the full line locally, but keep the task excerpt bounded.
          'Code ' + quote(note.text.slice(0, 300)),
        ].join('\n'),
      )
    }
  }
  return {
    kind: 'task',
    worker,
    file: files[0],
    evidenceKind: 'review',
    contextDraft: reference.filter(Boolean).join('\n\n'),
    reviewDraft: {
      key,
      title: 'Address review feedback',
      files: files.join(', '),
      context: comments.join('\n\n'),
      expected:
        'Verify line references against the current checkout. Address each comment, verify the changes, and flag anything unresolved.',
    },
  }
}
