import { projectTags } from '../projectLabels'
import { createContext, useContext, useMemo } from 'react'
import type { DetailProps } from '../types'

export type Scope = DetailProps & {
  busy: boolean
  run: (action: string, data?: Record<string, unknown>, done?: (result: any) => void) => Promise<boolean>
}

export const Context = createContext<Scope | null>(null)

export const usePanel = () => useContext(Context)!

export function useProjectTag() {
  const { snapshot, p } = usePanel()
  const projects = snapshot?.projects
  return useMemo(() => projectTags(projects ?? []).get(p.id), [projects, p.id])
}
