export type Routine = { name: string; instructions: string; fields: string[] }
export type Version = {
  revision: number
  routine: Routine
  fieldIds: string[]
  layout: 'columns' | 'stacked' | 'writing-first'
  accent: 'default' | 'teal' | 'amber' | 'rose' | 'blue'
}
export type Writing = { title: string; output: string }
export type Entry = Writing & {
  id: string
  inputs: string[]
  createdAt: number
  revision?: number
  runId?: string
}
type Field = { id: string; label: string; value: string }
type Pending = { id: string; revision: number }
export type Editor = Writing & {
  fields: Field[]
  entryId?: string
  pending?: Pending
  report?: { runId: string; revision: number }
}
type LegacyDraft = Writing & { inputs: string[]; entryId?: string; saveId?: string }
export type StoredDraft = Editor | LegacyDraft

export const titleLimit = 160
export const inputLimit = 8000
export const outputLimit = 16000
export const blank: Editor = { title: '', output: '', fields: [] }

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i

export function validText(value: string, limit: number) {
  return value.length <= limit && !/[\0\uD800-\uDFFF]/u.test(value)
}

export function validTitle(value: string) {
  return !!value.trim() && validText(value, titleLimit) && !/[\p{Cc}\p{Bidi_Control}]/u.test(value)
}

function validId(id: unknown) {
  return typeof id === 'string' && uuid.test(id)
}

export function validDraft(draft: StoredDraft | null, mode: 'entry' | 'recovery' = 'entry') {
  // An unfinished local edit can exceed a submission limit. Entries used
  // for starting new work and legacy records still use the original limits.
  if (typeof draft !== 'object' || !draft) return false
  const editing = mode === 'recovery' && 'fields' in draft && draft.pending === undefined
  if (
    typeof draft.title !== 'string' ||
    (!editing && draft.title.length > titleLimit) ||
    typeof draft.output !== 'string' ||
    (!editing && draft.output.length > outputLimit) ||
    (draft.entryId !== undefined && !validId(draft.entryId))
  )
    return false

  if ('fields' in draft) {
    return (
      Array.isArray(draft.fields) &&
      (draft.report === undefined ||
        (validId(draft.report?.runId) &&
          Number.isSafeInteger(draft.report.revision) &&
          draft.report.revision > 0)) &&
      draft.fields.every(
        (field) =>
          typeof field?.id === 'string' &&
          typeof field.label === 'string' &&
          typeof field.value === 'string' &&
          // A pending save can also contain unsent retired fields.
          (mode === 'recovery' || field.value.length <= inputLimit),
      ) &&
      (draft.pending === undefined ||
        (!!draft.pending &&
          validId(draft.pending.id) &&
          Number.isSafeInteger(draft.pending.revision) &&
          draft.pending.revision >= 1))
    )
  }
  return (
    Array.isArray(draft.inputs) &&
    draft.inputs.length <= 6 &&
    draft.inputs.every((input) => typeof input === 'string' && input.length <= inputLimit) &&
    (draft.saveId === undefined || validId(draft.saveId))
  )
}

export function initialVersion(routine: Routine): Version {
  return {
    revision: 1,
    routine,
    fieldIds: routine.fields.map((_, index) => 'initial-' + index),
    layout: 'columns',
    accent: 'default',
  }
}

function fieldsFromInputs(inputs: string[], version?: Version): Field[] {
  return inputs.flatMap((value, index) => {
    if (!value) return []
    return [
      {
        id: version?.fieldIds[index] ?? 'initial-' + index,
        label: version?.routine.fields[index] ?? 'Field ' + (index + 1),
        value,
      },
    ]
  })
}

export function entryFields(entry: Entry, version?: Version) {
  return entry.inputs.map((value, index) => ({
    label: version?.routine.fields[index] ?? 'Field ' + (index + 1),
    value,
  }))
}

export function fromEntry(entry: Entry, version?: Version): Editor {
  const { id, title, output, inputs } = entry
  return { entryId: id, title, output, fields: fieldsFromInputs(inputs, version) }
}

export function restoreDraft(stored: StoredDraft, initial?: Version): Editor {
  if ('fields' in stored) return stored
  const { inputs, saveId, ...writing } = stored
  return {
    ...writing,
    fields: fieldsFromInputs(inputs, initial),
    pending: saveId ? { id: saveId, revision: 1 } : undefined,
  }
}

export function inputsFor(editor: Editor, version: Version) {
  return version.fieldIds.map((id) => editor.fields.find((field) => field.id === id)?.value ?? '')
}

export function retiredFields(editor: Editor, current: Version, versions: Version[]) {
  return editor.fields
    .filter((field) => !current.fieldIds.includes(field.id))
    .map((field) => {
      const version = versions.find((version) => version.fieldIds.includes(field.id))
      const label = version?.routine.fields[version.fieldIds.indexOf(field.id)] ?? field.label
      return { ...field, label }
    })
}

export function updateInput(editor: Editor, id: string, label: string, value: string) {
  const fields = editor.fields.filter((field) => field.id !== id)
  if (value) fields.push({ id, label, value })
  return fields
}

export function sameInputs(a: string[], b: string[]) {
  return a.length === b.length && a.every((value, i) => value === b[i])
}
