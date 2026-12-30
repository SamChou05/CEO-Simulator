export const kinds = ['plan', 'task', 'update'] as const
export type Kind = (typeof kinds)[number]
export type Source = { file: string; row: number; text: string }
export type Fields = { title: string; body: string; date: string; owner: string; status: string }
export type Item = Fields & {
  id: string
  revision: number
  kind: Kind
  links: string[]
  source?: Source
}
export type View = {
  name: string
  kinds: Kind[]
  layout: 'list' | 'timeline' | 'board'
  labels?: Partial<Record<keyof Fields, string>>
}
export type Project = { id: string; name: string; revision: number; items: Item[]; views: View[] }
export type Change = { id: string; revision: number; patch: Partial<Fields>; reason: string }
export type Citation = { id: string; revision: number; quote: string }
export type Proposal = {
  uncertainty?: 'conflict' | 'insufficient'
  answer: string
  citations: Citation[]
  changes: Change[]
  views?: View[]
}
