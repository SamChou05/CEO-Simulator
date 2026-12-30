import { useMemo, type ReactNode } from 'react'
import { Roster } from './Avatar'
import { modelHint } from './office/ModelHint'
import { turnAccounts } from './TurnSettings'
import type { Snapshot, TurnSettings } from './types'

// Only resolve live agents against their own project's confirmed account.
// A display roster can copy a worker to qualify a duplicate name, retaining
// the same settings object. Never match by display name or legacy skin.
export function SpriteRoster({
  snapshot,
  disconnected,
  children,
}: {
  snapshot: Snapshot
  disconnected: boolean
  children: ReactNode
}) {
  const roster = useMemo(() => {
    const result = new WeakMap<object, TurnSettings | undefined>()
    const accounts = turnAccounts(snapshot)
    for (const project of snapshot.projects ?? [])
      for (const w of project.workers) {
        const settings = disconnected ? undefined : modelHint(project, w, accounts)
        result.set(w, settings)
        if (w.nextSettings && typeof w.nextSettings === 'object') result.set(w.nextSettings, settings)
      }
    return result
  }, [snapshot, disconnected])
  return <Roster.Provider value={roster}>{children}</Roster.Provider>
}
