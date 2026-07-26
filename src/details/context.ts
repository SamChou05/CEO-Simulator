import { createContext, useContext } from 'react'
import type { DetailProps } from '../types'

export type Scope = DetailProps & {
  busy: boolean
  run: (action: string, data?: Record<string, unknown>, done?: (result: any) => void) => Promise<boolean>
}

export const Context = createContext<Scope | null>(null)

export const usePanel = () => useContext(Context)!
