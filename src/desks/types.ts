export type Space = 'content' | 'operations'
export type CustomId = `custom-${string}`
export type CustomSpace = { id: CustomId; name: string; routine?: true; historyRevision?: number }
export type Destination = Space | 'today' | 'coding' | CustomId
export type DeskItem = {
  id: string
  revision: number
  title: string
  body: string
  stage: string
  date: string
  label: string
  archived: boolean
  updatedAt: number
}
export type DeskData = Record<Space, DeskItem[]> & { revision: number }
export type DeskViewProps = {
  items: DeskItem[]
  view: string
  open: (id: string) => void
  create: (defaults?: Partial<DeskItem>) => void
  save: (item: DeskItem) => Promise<DeskItem>
}
export function localDate(day = new Date()) {
  return [
    String(day.getFullYear()).padStart(4, '0'),
    String(day.getMonth() + 1).padStart(2, '0'),
    String(day.getDate()).padStart(2, '0'),
  ].join('-')
}
export const deskNames = { coding: 'Coding', today: 'Today', content: 'Content', operations: 'Operations' }
export const stageNames: Record<Space, Record<string, string>> = {
  content: { draft: 'Drafting', review: 'In review', scheduled: 'Scheduled', published: 'Published' },
  operations: { todo: 'To do', doing: 'In progress', blocked: 'Blocked', done: 'Done' },
}
