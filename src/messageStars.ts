import { useMemo } from 'react'
import { identifier, timestamp } from '../server/attempt-evidence.mjs'
import { useLocalText } from './localDrafts'
import type { Message, Project } from './types'

// Keep the identity of the receipt, never its contents, delivery state or
// position in the list. A question and its reply can be saved separately.
type Reference = [string, boolean, string, string | null, string, string, number]
type Source = Pick<Project, 'id' | 'demo'>
function valid(row: unknown): row is Reference {
  if (!Array.isArray(row) || row.length !== 7) return false
  const [project, demo, id, from, to, kind, at] = row
  return (
    identifier(project) &&
    typeof demo === 'boolean' &&
    identifier(id) &&
    (from === null || identifier(from)) &&
    identifier(to) &&
    ['question', 'handoff', 'message'].includes(kind) &&
    timestamp(at)
  )
}

function read(raw: string) {
  const index = new Map<string, Reference>()
  if (!raw) return index
  try {
    const rows = JSON.parse(raw)
    if (Array.isArray(rows))
      for (const row of rows) {
        if (valid(row)) index.set(JSON.stringify(row), row)
      }
  } catch {
    // A malformed preference is never a reason to hide the message list.
  }
  return index
}

function messageReference(p: Source, m: Message): Reference {
  return [p.id, !!p.demo, m.id, m.from ?? null, m.to, m.kind, m.at]
}

export function useMessageStars() {
  const { text, temporary, updateText } = useLocalText('relay:message-stars:v1')
  const stars = useMemo(() => read(text), [text])
  const matches = useMemo(
    () => (p: Source, m: Message) => !!stars.size && stars.has(JSON.stringify(messageReference(p, m))),
    [stars],
  )
  const set = (p: Source, m: Message, active: boolean) => {
    const ref = messageReference(p, m)
    if (!valid(ref)) return
    // Merge against the latest storage value even if a different tab's
    // storage event hasn't reached this tab yet.
    updateText((raw) => {
      const current = read(raw)
      if (active) current.set(JSON.stringify(ref), ref)
      else current.delete(JSON.stringify(ref))
      return current.size ? JSON.stringify([...current.values()]) : ''
    })
  }
  return { matches, set, temporary, eligible: (p: Source, m: Message) => valid(messageReference(p, m)) }
}
