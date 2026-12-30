import { useCallback, useEffect, useRef, useState } from 'react'
import { validFrontend } from '../../server/frontend-spec.mjs'
import { deskNames, type CustomSpace, type Destination } from '../desks/types'
import { readLayoutDraft } from '../design/layoutDraft'
import { readDesignDraft } from '../frontends/designDraft'
import {
  listCopyMetadata,
  readCopyMetadata,
  subscribeDesignerCopies,
  type DesignerCopy,
} from '../frontends/designerStore'
import { readProposal } from './proposalDraft'
import {
  listRoutineDraftMetadata,
  readRoutineDraftMetadata,
  routineDraftChanged,
  routineDraftKey,
  type RoutineDraftMetadata,
} from './workbench/recovery'

type Space = Exclude<Destination, 'coding'>
type Workspace = { id: Space; name: string; routine?: true }
export type WorkspaceDraft = {
  id: string
  target: 'workspace'
  kind: 'entry' | DesignerCopy['kind']
  copyId: string
  space: Space
  workspace: string
  title: string
  updated: number
  attached: false
}

const customId = /^custom-[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/
const builtIns = (['today', 'content', 'operations'] as const).map((id) => ({ id, name: deskNames[id] }))
const empty = { drafts: [], unavailable: false }

function cleanTitle(value: string) {
  return value.replace(/[\p{Cc}\p{Cs}\p{Bidi_Control}]/gu, ' ').trim()
}

function title(value: string, fallback: string) {
  const name = cleanTitle(value)
  return name.length <= 100
    ? name || fallback
    : name
        .slice(0, 99)
        .replace(/[\ud800-\udbff]$/, '')
        .trimEnd() + '…'
}

function workspaceDraft(
  workspace: Workspace,
  kind: WorkspaceDraft['kind'],
  copyId: string,
  name: string,
  updated: number,
): WorkspaceDraft {
  return {
    id: `workspace:${workspace.id}:${kind}:${copyId}`,
    target: 'workspace',
    kind,
    copyId,
    space: workspace.id,
    workspace: title(workspace.name, 'Workspace'),
    title: name,
    updated,
    attached: false,
  }
}

function designerTitle(row: DesignerCopy, routine: boolean) {
  switch (row.kind) {
    case 'full':
      return 'Workspace request'
    case 'tools':
      return routine ? undefined : 'Layout request'
    case 'routine':
      return routine ? 'Routine request' : undefined
    case 'proposal': {
      const proposal = routine && readProposal(row.text)
      if (proposal) return title(proposal.plan.routine.name, 'Routine proposal')
      return
    }
    case 'layout': {
      const layout = !routine && readLayoutDraft(row.text, row.scope)
      if (layout) return title(layout.design?.name ?? layout.code?.design.name ?? '', 'Unfinished layout')
      return
    }
    case 'design': {
      const design = readDesignDraft(row.text)
      if (!design) return
      const app = design.preview?.app
      if (validFrontend(app, row.scope)) return title((app as { name: string }).name, 'Workspace design')
      if (design.code) return 'Unfinished code'
    }
  }
}

const copyKey = (space: string, id: string) => `${space}:${id}`

function visibleEntries(rows: Iterable<RoutineDraftMetadata>, spaces: ReadonlyMap<string, Workspace>) {
  const copies = Array.from(rows)
  const replaced = new Set<string>()
  for (const row of copies) if (row.replaces) replaced.add(copyKey(row.space, row.replaces))
  return copies.flatMap((row) => {
    const workspace = spaces.get(row.space)
    return workspace && !replaced.has(copyKey(row.space, row.id))
      ? [workspaceDraft(workspace, 'entry', row.id, cleanTitle(row.title) || 'Untitled entry', row.updatedAt)]
      : []
  })
}

export function useWorkspaceDrafts(
  customSpaces: CustomSpace[] | undefined,
  enabled: boolean,
): { drafts: WorkspaceDraft[]; unavailable: boolean; refresh: () => void } {
  const spaceKey = JSON.stringify([
    ...builtIns,
    ...(customSpaces ?? [])
      .filter(({ id, name }) => customId.test(id) && typeof name === 'string' && !!name.trim())
      .map(({ id, name, routine }) => ({ id, name, ...(routine === true && { routine }) }))
      .sort((a, b) => a.id.localeCompare(b.id)),
  ])
  const [state, setState] = useState<{ drafts: WorkspaceDraft[]; unavailable: boolean; key: string }>()
  const requestRefresh = useRef<() => void>(undefined)
  const refresh = useCallback(() => requestRefresh.current?.(), [])

  useEffect(() => {
    if (!enabled) {
      setState(undefined)
      return
    }
    const workspaces = new Map<string, Workspace>(
      (JSON.parse(spaceKey) as Workspace[]).map((space) => [space.id, space]),
    )
    const routineSpaces = new Set<string>(
      [...workspaces.values()].filter((space) => space.routine).map((space) => space.id),
    )
    const designers = new Map<string, WorkspaceDraft>()
    let entries = new Map<string, RoutineDraftMetadata>()
    let designerUnavailable = false
    let entriesUnavailable = false
    let closed = false
    let running = false
    let reload = false
    let timer: number | undefined
    const changedCopies = new Map<string, Pick<DesignerCopy, 'scope' | 'id'>>()
    const changedEntries = new Set<string>()

    function project(row: DesignerCopy) {
      const workspace = workspaces.get(row.scope)
      if (!workspace) return
      const name = designerTitle(row, workspace.routine === true)
      if (name) return workspaceDraft(workspace, row.kind, row.id, name, row.updated)
    }

    function schedule(delay = 120) {
      if (closed || running || timer !== undefined) return
      timer = window.setTimeout(() => {
        timer = undefined
        void update()
      }, delay)
    }

    async function update() {
      running = true
      const all = reload
      const copies = [...changedCopies]
      const keys = [...changedEntries]
      reload = false
      changedCopies.clear()
      changedEntries.clear()

      if (all) {
        try {
          entries = listRoutineDraftMetadata(routineSpaces)
          entriesUnavailable = false
        } catch {
          entries.clear()
          entriesUnavailable = true
        }
        designers.clear()
        try {
          const rows = await listCopyMetadata([...workspaces.keys()], project)
          for (const row of rows) designers.set(copyKey(row.space, row.copyId), row)
          designerUnavailable = false
        } catch {
          designerUnavailable = true
        }
      } else {
        for (const key of keys) {
          entries.delete(key)
          try {
            const row = readRoutineDraftMetadata(key)
            if (row) entries.set(key, row)
          } catch {
            entriesUnavailable = true
          }
        }
        await Promise.all(
          copies.map(async ([key, { scope, id }]) => {
            designers.delete(key)
            try {
              const row = await readCopyMetadata(scope, id, project)
              if (row) designers.set(key, row)
            } catch {
              designerUnavailable = true
            }
          }),
        )
      }
      running = false
      if (closed) return
      const drafts = [...designers.values(), ...visibleEntries(entries.values(), workspaces)]
      drafts.sort((a, b) => b.updated - a.updated || a.id.localeCompare(b.id))
      setState({ drafts, unavailable: designerUnavailable || entriesUnavailable, key: spaceKey })
      if (reload || changedEntries.size || changedCopies.size) schedule()
    }

    function refreshAll() {
      reload = true
      schedule(0)
    }

    function entryChanged(key: string) {
      const entry = routineDraftKey(key)
      if (!entry || !routineSpaces.has(entry.space)) return
      changedEntries.add(key)
      schedule()
    }

    function storageChanged(event: StorageEvent) {
      if (event.key === null) refreshAll()
      else entryChanged(event.key)
    }

    function localEntryChanged(event: Event) {
      const key = (event as CustomEvent<unknown>).detail
      if (typeof key === 'string') entryChanged(key)
    }

    const unsubscribe = subscribeDesignerCopies((change) => {
      if (!workspaces.has(change.scope)) return
      changedCopies.set(copyKey(change.scope, change.id), change)
      schedule()
    })
    requestRefresh.current = refreshAll
    refreshAll()
    window.addEventListener(routineDraftChanged, localEntryChanged)
    window.addEventListener('storage', storageChanged)
    window.addEventListener('focus', refreshAll)
    window.addEventListener('pageshow', refreshAll)
    document.addEventListener('visibilitychange', refreshAll)
    return () => {
      closed = true
      requestRefresh.current = undefined
      window.clearTimeout(timer)
      unsubscribe()
      window.removeEventListener(routineDraftChanged, localEntryChanged)
      window.removeEventListener('storage', storageChanged)
      window.removeEventListener('focus', refreshAll)
      window.removeEventListener('pageshow', refreshAll)
      document.removeEventListener('visibilitychange', refreshAll)
    }
  }, [enabled, spaceKey])

  return {
    ...(enabled && state?.key === spaceKey
      ? { drafts: state.drafts, unavailable: state.unavailable }
      : empty),
    refresh,
  }
}
