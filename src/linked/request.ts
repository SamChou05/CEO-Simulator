import { separatePassages } from '../../server/linked-passages.mjs'
import { kinds, type Change, type Fields, type Item, type Project, type Proposal, type View } from './model'

export const scopeLimit = 48_000
export const promptLimit = 4_000
export const fieldLabels = {
  title: 'Title',
  body: 'Body',
  date: 'Date',
  owner: 'Owner',
  status: 'Status',
} satisfies Record<keyof Fields, string>

type ScopedItem = Omit<Item, 'source'>
const fields = Object.keys(fieldLabels) as (keyof Fields)[]
const fieldLimits = { title: 160, body: 16_000, date: 10, owner: 100, status: 100 }
const unsafeText = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\uD800-\uDFFF\p{Bidi_Control}]/u

export function scopedItems(items: readonly Item[], ids: ReadonlySet<string>): ScopedItem[] {
  const selected = items.filter(({ id }) => ids.has(id))
  const included = new Set(selected.map(({ id }) => id))
  return selected.map(({ id, revision, kind, title, body, date, owner, status, links }) => ({
    id,
    revision,
    kind,
    title,
    body,
    date,
    owner,
    status,
    links: links.filter((peer) => included.has(peer)),
  }))
}

export function validPrompt(value: unknown): value is string {
  return text(value, promptLimit)
}

function text(value: unknown, limit: number): value is string {
  return typeof value === 'string' && value.length <= limit && !unsafeText.test(value)
}

function object(value: unknown): value is Record<string, unknown> {
  return value != null && typeof value === 'object' && !Array.isArray(value)
}

function onlyKeys(value: Record<string, unknown>, keys: string[]) {
  return Object.keys(value).every((key) => keys.includes(key))
}

function line(value: string) {
  return !/[\t\r\n\u2028\u2029]/u.test(value)
}

function validField(key: keyof Fields, value: unknown): value is string {
  if (!text(value, fieldLimits[key])) return false
  if (key === 'body') return true
  if (key === 'title') return !!value.trim() && line(value)
  if (key !== 'date') return line(value)
  if (value === '') return true
  const day = Date.parse(value + 'T00:00:00.000Z')
  return (
    /^\d{4}-\d{2}-\d{2}$/.test(value) &&
    !value.startsWith('0000-') &&
    Number.isFinite(day) &&
    new Date(day).toISOString().slice(0, 10) === value
  )
}

function validViews(value: unknown): value is View[] {
  if (!Array.isArray(value) || value.length > 6) return false
  const names = new Set<string>()
  return value.every((view) => {
    if (
      !object(view) ||
      !text(view.name, 48) ||
      !view.name.trim() ||
      !line(view.name) ||
      (view.layout !== 'list' && view.layout !== 'timeline' && view.layout !== 'board') ||
      !Array.isArray(view.kinds) ||
      !view.kinds.length ||
      new Set(view.kinds).size !== view.kinds.length ||
      view.kinds.some((kind) => !kinds.includes(kind)) ||
      !onlyKeys(view, ['name', 'layout', 'kinds', 'labels']) ||
      (Object.hasOwn(view, 'labels') && !validLabels(view.labels))
    )
      return false
    const name = view.name.trim().toLowerCase()
    if (names.has(name)) return false
    names.add(name)
    return true
  })
}

function validLabels(value: unknown) {
  return (
    object(value) &&
    Object.entries(value).every(
      ([field, label]) =>
        Object.hasOwn(fieldLabels, field) && text(label, 48) && !!label.trim() && line(label),
    )
  )
}

export function sameViews(left: readonly View[], right: readonly View[]) {
  return (
    left.length === right.length &&
    left.every((view, index) => {
      const other = right[index]
      return (
        view.name === other.name &&
        view.layout === other.layout &&
        view.kinds.length === other.kinds.length &&
        view.kinds.every((kind, position) => kind === other.kinds[position]) &&
        fields.every((field) => view.labels?.[field] === other.labels?.[field])
      )
    })
  )
}

export function currentProposal(base: Project, current: Project, items: readonly ScopedItem[]) {
  if (base.id !== current.id || base.revision !== current.revision || !sameViews(base.views, current.views))
    return false
  const revisions = new Map(current.items.map(({ id, revision }) => [id, revision]))
  return items.every(({ id, revision }) => revisions.get(id) === revision)
}

export function readProposal(value: unknown, items: readonly ScopedItem[]): Proposal | undefined {
  if (
    !object(value) ||
    !onlyKeys(value, ['answer', 'citations', 'changes', 'views', 'uncertainty']) ||
    !text(value.answer, 8_000) ||
    !value.answer.trim() ||
    !Array.isArray(value.citations) ||
    value.citations.length > 100 ||
    !Array.isArray(value.changes) ||
    value.changes.length > items.length ||
    (Object.hasOwn(value, 'views') && !validViews(value.views))
  )
    return

  const byId = new Map(items.map((item) => [item.id, item]))
  const citations: Proposal['citations'] = []
  const cited = new Set<string>()
  for (const citation of value.citations) {
    if (
      !object(citation) ||
      !onlyKeys(citation, ['id', 'revision', 'quote']) ||
      typeof citation.id !== 'string'
    )
      return
    const quote = citation.quote
    if (!text(quote, 240) || !quote.trim()) return
    const item = byId.get(citation.id)
    if (!item || item.revision !== citation.revision || !fields.some((field) => item[field].includes(quote)))
      return
    const key = item.id + '\0' + quote
    if (cited.has(key)) return
    cited.add(key)
    citations.push({ id: item.id, revision: item.revision, quote })
  }

  const sources = new Set(citations.map(({ id }) => id))
  const changes: Change[] = []
  const seen = new Set<string>()
  for (const change of value.changes) {
    if (
      !object(change) ||
      !onlyKeys(change, ['id', 'revision', 'patch', 'reason']) ||
      typeof change.id !== 'string' ||
      !sources.has(change.id) ||
      seen.has(change.id) ||
      !object(change.patch) ||
      !text(change.reason, 1_000) ||
      !change.reason.trim()
    )
      return
    const item = byId.get(change.id)
    if (!item || item.revision !== change.revision || !Object.keys(change.patch).length) return
    seen.add(item.id)
    const patch: Partial<Fields> = {}
    for (const [key, value] of Object.entries(change.patch)) {
      if (!Object.hasOwn(fieldLabels, key)) return
      const field = key as keyof Fields
      if (!validField(field, value)) return
      if (item[field] !== value) patch[field] = value
    }
    if (!Object.keys(patch).length) return
    changes.push({ id: item.id, revision: item.revision, patch, reason: change.reason })
  }

  const proposal: Proposal = { answer: value.answer, citations, changes }
  if (Object.hasOwn(value, 'uncertainty')) {
    if (
      (value.uncertainty !== 'conflict' && value.uncertainty !== 'insufficient') ||
      (value.uncertainty === 'conflict' && !separatePassages(citations, byId, fields)) ||
      value.changes.length ||
      value.views
    )
      return
    proposal.uncertainty = value.uncertainty
  }
  if (Array.isArray(value.views)) proposal.views = value.views
  return proposal
}
