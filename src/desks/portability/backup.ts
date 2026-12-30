import { privateText } from '../../../server/files/private.mjs'
import { deskRequest } from '../data'
import { deskNames, stageNames, type DeskItem, type Space } from '../types'

const format = 'relay-workspace-data'
const version = 1
const maxBytes = 64 * 1024 * 1024
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/
const sizeError = 'Backups can be up to 64 MiB.'

type Backup = { format: typeof format; version: typeof version; space: Space; records: DeskItem[] }
type CopyStatus = 'new' | 'copied' | 'conflict'
type DeskWrite = { space: Space; requestId: string; item: Omit<DeskItem, 'updatedAt'> }
export type CopyPlan = { action: DeskWrite; status: CopyStatus }

function object(value: unknown): value is Record<string, unknown> {
  return !!value && Object.getPrototypeOf(value) === Object.prototype
}

function keys(value: Record<string, unknown>, expected: string[]) {
  return Object.keys(value).length === expected.length && expected.every((key) => Object.hasOwn(value, key))
}

function text(value: unknown, limit: number): value is string {
  // An isolated UTF-16 surrogate cannot round-trip through the desk write API.
  return typeof value === 'string' && value.length <= limit && !/[\0\p{Cs}]/u.test(value)
}

function dateValue(value: unknown) {
  if (value === '') return true
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value) || value.startsWith('0000'))
    return false
  const day = Date.parse(value + 'T00:00:00Z')
  return Number.isFinite(day) && new Date(day).toISOString().slice(0, 10) === value
}

function integer(value: unknown, minimum: number) {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= minimum
}

// Keep version 1 aligned with the validated desk create fields and the
// metadata returned by GET /api/desks. Reject fields we cannot preserve.
function validRecord(value: unknown, space: Space): value is DeskItem {
  if (
    !object(value) ||
    !keys(value, ['id', 'revision', 'updatedAt', 'title', 'body', 'label', 'date', 'stage', 'archived'])
  )
    return false
  const { id, revision, updatedAt, title, body, label, date, stage, archived } = value
  return (
    typeof id === 'string' &&
    uuid.test(id) &&
    integer(revision, 1) &&
    integer(updatedAt, 0) &&
    text(title, 160) &&
    !!title.trim() &&
    !/[\r\n]/.test(title) &&
    text(label, 80) &&
    !/[\r\n]/.test(label) &&
    text(body, 50000) &&
    typeof stage === 'string' &&
    Object.hasOwn(stageNames[space], stage) &&
    dateValue(date) &&
    (stage !== 'scheduled' || date !== '') &&
    typeof archived === 'boolean'
  )
}

function checkRecords(records: unknown, space: Space): DeskItem[] {
  if (!Array.isArray(records)) throw new Error('The backup must contain a records list.')
  const seen = new Set<string>()
  return records.map((record: unknown, index) => {
    if (!validRecord(record, space))
      throw new Error(`Record ${index + 1} contains invalid or unexpected fields.`)
    if (seen.has(record.id)) throw new Error(`Record ${index + 1} repeats a source ID.`)
    seen.add(record.id)
    return record
  })
}

// JSON.parse checks grammar but accepts duplicate names, keeping the final
// value. Scan the valid string and brace tokens before trusting the object.
function rejectDuplicateKeys(source: string) {
  const names: Set<string>[] = []
  const tokens = /"(?:[^"\\]|\\.)*"([\t\n\r ]*:)?|[{}]/gs
  for (const token of source.matchAll(tokens)) {
    if (token[0] === '{') names.push(new Set())
    else if (token[0] === '}') names.pop()
    else if (token[1]) {
      const key: string = JSON.parse(token[0].slice(0, -token[1].length))
      const current = names[names.length - 1]
      if (current.has(key)) throw new Error('The backup repeats a JSON field name.')
      current.add(key)
    }
  }
}

export async function readBackup(file: File, space: Space) {
  if (file.size > maxBytes) throw new Error(sizeError)
  let source: string
  let backup: unknown
  try {
    source = new TextDecoder('utf-8', { fatal: true }).decode(await file.arrayBuffer())
    backup = JSON.parse(source)
  } catch {
    throw new Error('Choose a valid UTF-8 JSON backup.')
  }
  if (!object(backup) || backup.format !== format || backup.version !== version)
    throw new Error('This backup format or version is unsupported.')
  if (!keys(backup, ['format', 'version', 'space', 'records']))
    throw new Error('The backup contains invalid or unexpected fields.')
  if (backup.space !== 'content' && backup.space !== 'operations')
    throw new Error('Unknown workspace in the backup.')
  if (backup.space !== space) throw new Error(`Open ${deskNames[backup.space]} to import this backup.`)

  rejectDuplicateKeys(source)
  const records = checkRecords(backup.records, space)
  // A backup is all-or-nothing at review time. Keep flagged content out of
  // the preview and out of all requests, even when other rows are safe.
  let flagged = 0
  let first = 0
  for (const [index, { title, label, body }] of records.entries()) {
    if ([title, label, body].some(privateText)) {
      flagged++
      first ||= index + 1
    }
  }
  if (flagged)
    throw new Error(
      `Potential credentials detected in ${flagged} ${flagged === 1 ? 'record' : 'records'}, starting at record ${first}. Remove the sensitive text before importing.`,
    )
  return records
}

export function makeBackup(space: Space, records: unknown) {
  const backup: Backup = { format, version, space, records: checkRecords(records, space) }
  const blob = new Blob([JSON.stringify(backup, null, 2) + '\n'], { type: 'application/json' })
  if (blob.size > maxBytes) throw new Error(sizeError)
  return blob
}

function copyUuid(hex: string) {
  const variant = ((Number.parseInt(hex[16], 16) & 3) | 8).toString(16)
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-${variant}${hex.slice(17, 20)}-${hex.slice(20, 32)}`
}

async function sha256(value: unknown) {
  const bytes = new TextEncoder().encode(JSON.stringify(value))
  const hash = await crypto.subtle.digest('SHA-256', bytes)
  return Array.from(new Uint8Array(hash), (byte) => byte.toString(16).padStart(2, '0')).join('')
}

async function prepareCopy(space: Space, record: DeskItem) {
  const { title, body, stage, date, label, archived } = record
  const data = { title, body, stage, date, label, archived }
  // The same source record and saved text get the same copy after reload or
  // re-export. A changed source payload is a separate, explicitly reviewed copy.
  const identity = await sha256(['relay-workspace-copy', version, space, record.id, data])
  const id = copyUuid(identity.slice(0, 32))
  const requestId = copyUuid(identity.slice(32))
  // Match the existing writeDesk receipt, whose digest also covers the create revision.
  const digest = await sha256([space, id, 0, data])
  return {
    action: { space, requestId, item: { id, revision: 0, ...data } },
    probe: { id, requestId, digest },
  }
}

export async function dryRun(space: Space, records: DeskItem[], signal: AbortSignal): Promise<CopyPlan[]> {
  const ids = new Set(records.map((record) => record.id))
  const requests = new Set<string>()
  const plan: CopyPlan[] = []
  const batchSize = 128
  for (let offset = 0; offset < records.length; offset += batchSize) {
    signal.throwIfAborted()
    const batch = await Promise.all(
      records.slice(offset, offset + batchSize).map((record) => prepareCopy(space, record)),
    )
    for (const {
      probe: { id, requestId },
    } of batch) {
      if (ids.has(id) || requests.has(requestId)) throw new Error('The backup contains conflicting copy IDs.')
      ids.add(id)
      requests.add(requestId)
    }
    const { result } = await deskRequest(
      '/portability',
      { space, copies: batch.map(({ probe }) => probe) },
      signal,
    )
    if (
      !Array.isArray(result) ||
      result.length !== batch.length ||
      !result.every((status) => status === 'new' || status === 'copied' || status === 'conflict')
    )
      throw new Error('Could not confirm the dry run. Try again.')
    batch.forEach(({ action }, index) => plan.push({ action, status: result[index] }))
  }
  return plan
}

export async function importCopy(action: DeskWrite, signal: AbortSignal) {
  const { result } = await deskRequest('', action, signal)
  if (result?.id !== action.item.id || result.revision !== 1)
    throw new Error('Relay did not confirm the copy.')
}
