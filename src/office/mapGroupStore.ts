import { useMemo } from 'react'
import { identifier } from '../../server/attempt-evidence.mjs'
import type { Project } from '../types'
import { useLocalText } from '../localDrafts'

export type Group = { name: string; ids: string[] }
export const limit = 42
export const fold = (name: string) => name.normalize().trim().replace(/\s+/gu, ' ').toLowerCase()

export function validMembers(ids: string[]) {
  return !!ids.length && ids.every(identifier) && new Set(ids).size === ids.length
}

function parse(text: string): Group[] | undefined {
  try {
    const list = JSON.parse(text || '[]')
    const names = new Set<string>()
    if (!Array.isArray(list)) return
    for (const row of list) {
      if (
        typeof row?.name !== 'string' ||
        !row.name.trim() ||
        row.name.length > limit ||
        !Array.isArray(row.ids) ||
        !row.ids.every((id: unknown) => typeof id === 'string') ||
        names.has(fold(row.name))
      )
        return
      names.add(fold(row.name))
    }
    return list
  } catch {
    // Never overwrite a collection we can't read.
  }
}

export function useSavedGroups(p: Project) {
  const key = 'relay:map-groups:v1:' + JSON.stringify([p.id, !!p.demo])
  const { text, updateText, temporary } = useLocalText(key)
  const groups = useMemo(() => parse(text), [text])
  function write(next: Group[]) {
    let applied = false
    updateText((latest) => {
      if (!groups || latest !== text) return latest
      applied = true
      // Never persist the displayed names, accounts, mission, query or work.
      return next.length ? JSON.stringify(next.map(({ name, ids }) => ({ name, ids }))) : ''
    })
    return applied
  }
  return { groups, write, temporary }
}
