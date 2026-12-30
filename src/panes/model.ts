export type Kind =
  'workspace' | 'chat' | 'document' | 'browser' | 'dashboard' | 'app' | 'coding' | 'connected'
export type Tab = { id: string; kind: Kind; title: string; threadId?: string }
export type Pane = { type: 'pane'; id: string; tabs: Tab[]; active: string }
export type Split = {
  type: 'split'
  id: string
  axis: 'row' | 'column'
  ratio: number
  first: Node
  second: Node
} // row means side-by-side. ratio .15-.85
export type Node = Pane | Split
export type Project = {
  id: string
  name: string
  root: Node
  focus: string
  maximized?: string
  parked: Tab[]
}
export type Layout = {
  space: string
  revision: number
  current: string
  projects: Project[]
  collapsed: boolean
}
export type Command =
  | { type: 'project'; name: string }
  | { type: 'switch'; project: string }
  | { type: 'sidebar' }
  | { type: 'focus'; pane: string }
  | { type: 'activate' | 'close' | 'restore'; tab: string }
  | { type: 'add'; pane: string; kind: Kind; title?: string }
  | { type: 'split'; pane: string; axis: 'row' | 'column'; kind: Kind }
  | { type: 'move'; tab: string; pane: string }
  | { type: 'resize'; split: string; ratio: number }
  | { type: 'maximize'; pane: string }
  | { type: 'rename'; tab: string; title: string; expectedTitle?: string }

export type Message = { role: 'user' | 'assistant'; text: string }
export type Content = { tab: string; revision: number; text: string; url: string; messages: Message[] }
export type Edit = { tab: string; revision: number; before: string; after: string }
