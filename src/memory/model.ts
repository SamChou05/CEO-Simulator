export type Source = { space: string; kind: string; id: string; revision: number }
export type Item = {
  id: string
  space: string
  kind: 'fact' | 'event' | 'preference' | 'procedure'
  text: string
  scope: 'workspace' | 'personal'
  revision: number
  sources: Source[]
  updatedAt: number
}
export type Snapshot = {
  contribute: boolean
  read: boolean
  items: Item[]
  revision: number
}
export type Action =
  | { action: 'inspect' }
  | { action: 'learn'; text: string }
  | { action: 'settings'; read: boolean; contribute: boolean; expected: number }
  | { action: 'forget' | 'revoke'; id: string; expected: number }
  | { action: 'edit' | 'share'; id: string; expected: number; text: string }
  | { action: 'clear'; expected: number }
