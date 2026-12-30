import { createContext } from 'react'
import type { Project } from '../types'

// Reuse the desktop's ordered snapshot and guarded project navigation.
export const CodingPaneContext = createContext<{
  projects: Project[]
  current?: string
  disconnected: boolean
  open: (project: string) => void
} | null>(null)
