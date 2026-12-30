import { validRecordDate } from '../../server/component-api-spec.mjs'
import { kinds, type Fields, type Item, type Kind, type Source } from './model'

export type PlanFile = { name: string; text: string }
type Column = { header: string; field: string }
type FileMapping = { name: string; count: number; columns?: Column[] }
type PlanImport = { name: string; items: Item[]; files: FileMapping[] }
type RecordDraft = Fields & {
  source: Source
  kind: Kind
  key: string
  dependencies: string[]
  dependencyRow?: number
}
type ParsedNotes = { records: RecordDraft[]; heading?: string }

const textLimit = 100_000
const itemLimit = 100
const fileExtension = /\.(csv|md|markdown|txt)$/i
const invalidLine = /[\p{Cc}\p{Bidi_Control}\u2028\u2029\ud800-\udfff]/u
const invalidBody = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\ud800-\udfff]/u

function problem(file: string, row: number, message: string): never {
  throw new Error(`${file} (line ${row}). ${message}`)
}

function checkFileNames(files: readonly { name: string }[]) {
  if (!files.length) throw new Error('Choose at least one CSV, Markdown, or plain-text file.')
  if (files.length > itemLimit) throw new Error('Import up to 100 records at a time.')
  const names = new Set<string>()
  for (const { name } of files) {
    if (!name.trim() || name.length > 255 || /[/\\:]/u.test(name) || invalidLine.test(name))
      throw new Error('Use plain filenames up to 255 characters for the selected files.')
    if (!fileExtension.test(name))
      throw new Error(`Choose a .csv, .md, .markdown, or .txt file in place of ${name}.`)
    if (names.has(name))
      throw new Error(`Rename one of the selected files called ${name} so each source is distinct.`)
    names.add(name)
  }
}

export async function readPlanFiles(files: readonly File[]): Promise<PlanFile[]> {
  checkFileNames(files)
  let totalBytes = 0
  for (const file of files) {
    if (!Number.isSafeInteger(file.size) || file.size < 0) throw new Error(`Could not read ${file.name}.`)
    totalBytes += file.size
    if (totalBytes > 3 * textLimit) throw new Error('Choose files with up to 100,000 characters combined.')
  }
  const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })
  const result: PlanFile[] = []
  let totalText = 0
  for (const file of files) {
    let text: string
    try {
      const bytes = await file.arrayBuffer()
      if (bytes.byteLength !== file.size) throw new Error('File size changed.')
      text = decoder.decode(bytes)
    } catch {
      throw new Error(`Could not read ${file.name}. Choose a UTF-8 text file and try again.`)
    }
    totalText += text.length
    if (totalText > textLimit) throw new Error('Choose files with up to 100,000 characters combined.')
    result.push({ name: file.name, text })
  }
  return result
}

export const columnLabels = {
  id: 'ID',
  kind: 'Kind',
  title: 'Title',
  body: 'Body',
  date: 'Date',
  owner: 'Owner',
  status: 'Status',
  dependencies: 'Dependencies',
}
export type ColumnKey = keyof typeof columnLabels
type ColumnMatch = ColumnKey | null
type Matches = ReadonlyMap<string, readonly ColumnMatch[]>
type CsvMapping = { name: string; columns: { header: string; match: ColumnMatch }[] }
const headers = new Map<string, ColumnKey>([
  ['id', 'id'],
  ['key', 'id'],
  ['kind', 'kind'],
  ['type', 'kind'],
  ['title', 'title'],
  ['name', 'title'],
  ['task', 'title'],
  ['item', 'title'],
  ['summary', 'title'],
  ['body', 'body'],
  ['description', 'body'],
  ['details', 'body'],
  ['notes', 'body'],
  ['date', 'date'],
  ['due', 'date'],
  ['due date', 'date'],
  ['owner', 'owner'],
  ['assignee', 'owner'],
  ['status', 'status'],
  ['state', 'status'],
  ['dependencies', 'dependencies'],
  ['dependency', 'dependencies'],
  ['depends on', 'dependencies'],
  ['links', 'dependencies'],
])

function columnKey(header: string) {
  return headers.get(header.trim().toLowerCase().replace(/[_-]+/g, ' ').replace(/\s+/g, ' '))
}

function kindFor(value: string, fallback: Kind, source: Source): Kind {
  if (!value.trim()) return fallback
  const kind = kinds.find((kind) => kind === value.trim().toLowerCase())
  if (!kind) problem(source.file, source.row, 'Choose plan, task, or update for the kind.')
  return kind
}

function makeRecord(source: Source, data: Partial<Record<ColumnKey, string>>, fallback: Kind): RecordDraft {
  const title = data.title?.trim() ?? ''
  const owner = data.owner?.trim() ?? ''
  const status = data.status?.trim() ?? ''
  const date = data.date?.trim() ?? ''
  const body = data.body ?? ''
  const key = data.id?.trim() ?? ''
  const dependencyText = data.dependencies?.trim() ?? ''
  if (!title || title.length > 160 || invalidLine.test(title))
    problem(source.file, source.row, 'Enter a title on one line, up to 160 characters.')
  if (body.length > 16_000) problem(source.file, source.row, 'Keep the body to 16,000 characters per record.')
  if (owner.length > 100 || invalidLine.test(owner))
    problem(source.file, source.row, 'Enter an owner on one line, up to 100 characters.')
  if (status.length > 100 || invalidLine.test(status))
    problem(source.file, source.row, 'Enter a status on one line, up to 100 characters.')
  if (!validRecordDate(date))
    problem(source.file, source.row, 'Use a date in YYYY-MM-DD format or leave it empty.')
  if (invalidLine.test(key) || /[,;|]/.test(key) || invalidLine.test(dependencyText))
    problem(
      source.file,
      source.row,
      'Use single-line IDs and separate dependency IDs with commas or semicolons.',
    )
  const dependencies = [
    ...new Set(
      dependencyText
        .split(/[,;|]/)
        .map((id) => id.trim())
        .filter(Boolean),
    ),
  ]
  return {
    title,
    body,
    owner,
    status,
    date,
    kind: kindFor(data.kind ?? '', fallback, source),
    source,
    key,
    dependencies,
  }
}

type CsvRow = { cells: string[]; line: number; raw: string }

function csvRows(file: PlanFile) {
  const rows: CsvRow[] = []
  const { text } = file
  let start = 0
  let rowLine = 1
  let line = 1
  let cells: string[] = []
  let cell = ''
  let quoted = false
  let closed = false

  function finishCell() {
    cells.push(cell)
    cell = ''
    closed = false
  }

  function finishRow(end: number) {
    finishCell()
    if (cells.some((value) => value.trim())) {
      rows.push({ cells, line: rowLine, raw: text.slice(start, end) })
      if (rows.length > itemLimit + 1) throw new Error('Import up to 100 records at a time.')
    }
    cells = []
  }

  for (let index = text.startsWith('\ufeff') ? 1 : 0; index < text.length; index++) {
    const char = text[index]
    const newline = char === '\r' || char === '\n'
    if (newline) {
      const end = index + (char === '\r' && text[index + 1] === '\n' ? 2 : 1)
      line++
      if (quoted) cell += text.slice(index, end)
      else {
        finishRow(index)
        start = end
        rowLine = line
      }
      index = end - 1
    } else if (quoted) {
      if (char !== '"') cell += char
      else if (text[index + 1] === '"') {
        cell += char
        index++
      } else {
        quoted = false
        closed = true
      }
    } else if (char === ',') {
      finishCell()
    } else if (closed) {
      if (!/^[ \t]$/.test(char)) problem(file.name, line, 'Put a comma after the closing quote.')
    } else if (char === '"') {
      if (cell.trim())
        problem(file.name, line, 'Quote the entire field and escape literal quotes with two quotes.')
      cell = ''
      quoted = true
    } else {
      cell += char
    }
  }
  if (quoted) problem(file.name, rowLine, 'Close the quoted CSV field.')
  if (start < text.length) finishRow(text.length)
  return rows
}

function prepareCsv(file: PlanFile) {
  const [first, ...rows] = csvRows(file)
  if (!first) problem(file.name, 1, 'Add a header row with a Title column and at least one record.')
  if (!rows.length) problem(file.name, first.line, 'Add at least one record under the header.')
  for (const row of rows) {
    if (row.cells.length > first.cells.length)
      problem(file.name, row.line, 'This row has more columns than the header.')
  }
  const columns = first.cells.map((header) => ({
    header: header.trim() || '(Blank header)',
    match: columnKey(header) ?? null,
  }))
  return { name: file.name, columns, rows, headerLine: first.line }
}

type PreparedCsv = ReturnType<typeof prepareCsv>

function mapCsv(file: PreparedCsv, keys: readonly ColumnMatch[]) {
  if (keys.length !== file.columns.length)
    problem(file.name, file.headerLine, 'Review the match for each CSV column.')
  const seen = new Set<ColumnKey>()
  for (const key of keys) {
    if (key === null) continue
    if (!Object.hasOwn(columnLabels, key))
      problem(file.name, file.headerLine, 'Choose a supported field for each column.')
    if (seen.has(key)) problem(file.name, file.headerLine, `Match only one column to ${columnLabels[key]}.`)
    seen.add(key)
  }
  if (!seen.has('title')) problem(file.name, file.headerLine, 'Match one column to Title.')
  const columns = file.columns.map(({ header }, index) => ({
    header,
    field: keys[index] === null ? 'Source only' : columnLabels[keys[index]],
  }))
  const records = file.rows.map(({ cells, line, raw }) => {
    const data: Partial<Record<ColumnKey, string>> = {}
    keys.forEach((key, index) => {
      if (key) data[key] = cells[index] ?? ''
    })
    return makeRecord({ file: file.name, row: line, text: raw }, data, 'task')
  })
  return { records, columns }
}

type TextLine = { text: string; start: number; end: number; next: number }
type Marker = { index: number; title: string; kind: Kind; status?: string; heading?: true }

function textLines(text: string) {
  const lines: TextLine[] = []
  let start = 0
  for (const match of text.matchAll(/\r\n|\r|\n/g)) {
    const end = match.index
    const next = end + match[0].length
    lines.push({ text: text.slice(start, end), start, end, next })
    start = next
  }
  if (start < text.length) lines.push({ text: text.slice(start), start, end: text.length, next: text.length })
  return lines
}

function noteMarkers(lines: TextLine[]) {
  const markers: Marker[] = []
  let fence: string | undefined
  lines.forEach(({ text }, index) => {
    const line = index === 0 ? text.replace(/^\ufeff/, '') : text
    const delimiter = /^[ \t]{0,3}(`{3,}|~{3,})(.*)$/.exec(line)
    if (fence) {
      if (
        delimiter &&
        delimiter[1][0] === fence[0] &&
        delimiter[1].length >= fence.length &&
        !delimiter[2].trim()
      )
        fence = undefined
      return
    }
    if (delimiter) {
      fence = delimiter[1]
      return
    }
    const heading = /^[ \t]{0,3}#{1,6}[ \t]+(.+)$/.exec(line)
    const headingTitle = heading?.[1].replace(/[ \t]+#+[ \t]*$/, '').trim()
    const typed = /^(plan|task|update):[ \t]*(.+)$/i.exec(headingTitle ?? line.trimStart())
    if (typed) {
      markers.push({ index, title: typed[2], kind: typed[1].toLowerCase() as Kind, heading: true })
      return
    }
    if (headingTitle) {
      markers.push({ index, title: headingTitle, kind: 'plan', heading: true })
      return
    }
    const check = /^[ \t]*(?:[-+*]|\d+[.)])[ \t]+\[([ xX])\][ \t]+(.+)$/.exec(line)
    if (check) {
      markers.push({ index, title: check[2], kind: 'task', status: check[1] === ' ' ? 'To do' : 'Done' })
      return
    }
    const bullet = /^[ \t]{0,3}(?:[-+*]|\d+[.)])[ \t]+(.+)$/.exec(line)
    if (bullet) markers.push({ index, title: bullet[1], kind: 'task' })
  })
  return markers
}

const noteMetadata = new Set<ColumnKey>(['id', 'date', 'owner', 'status', 'dependencies'])

function filenameStem(name: string) {
  return name.replace(fileExtension, '').trim() || 'Imported plan'
}

function parseNotes(file: PlanFile): ParsedNotes {
  const { name, text } = file
  const title = filenameStem(name)
    .slice(0, 160)
    .replace(/[\ud800-\udbff]$/, '')
    .trimEnd()
  const lines = textLines(text)
  const markers = noteMarkers(lines)
  if (!markers.length) {
    return { records: [makeRecord({ file: name, row: 1, text }, { title, body: text }, 'plan')] }
  }
  const records: RecordDraft[] = []
  const prefix = text.slice(0, lines[markers[0].index].start)
  if (prefix.trim())
    records.push(makeRecord({ file: name, row: 1, text: prefix }, { title, body: prefix }, 'plan'))
  markers.forEach((marker, position) => {
    const end = markers[position + 1]?.index ?? lines.length
    const row = marker.index + 1
    const raw = text.slice(lines[marker.index].start, lines[end - 1].end)
    const data: Partial<Record<ColumnKey, string>> = { title: marker.title }
    const body: string[] = []
    let inMetadata = true
    let dependencyRow: number | undefined
    for (let index = row; index < end; index++) {
      const line = lines[index]
      const field = inMetadata && /^[ \t]*([a-z_-]+(?:[ \t]+[a-z_-]+)*)[ \t]*:(.*)$/i.exec(line.text)
      const key = field ? columnKey(field[1]) : undefined
      if (field && key && noteMetadata.has(key)) {
        if (Object.hasOwn(data, key))
          problem(name, index + 1, `Use one ${columnLabels[key]} line per record.`)
        if (key === 'dependencies') dependencyRow = index + 1
        data[key] = field[2]
      } else {
        if (line.text.trim()) inMetadata = false
        body.push(text.slice(line.start, line.next))
      }
    }
    data.body = body.join('').trim()
    data.status ??= marker.status
    records.push({ ...makeRecord({ file: name, row, text: raw }, data, marker.kind), dependencyRow })
  })
  return { records, heading: markers.find((marker) => marker.heading)?.title }
}

function resolveLinks(records: RecordDraft[], ids: string[]): Item[] {
  const byKey = new Map<string, string>()
  records.forEach(({ key, source }, index) => {
    if (!key) return
    if (byKey.has(key))
      problem(source.file, source.row, 'Use a distinct record ID across the selected files.')
    byKey.set(key, ids[index])
  })
  return records.map(({ key, dependencies, dependencyRow, ...record }, index) => {
    const { file, row } = record.source
    const line = dependencyRow ?? row
    const links = dependencies.map((dependency) => {
      if (dependency === key) problem(file, line, 'A record cannot depend on itself.')
      const linked = byKey.get(dependency)
      if (!linked && dependencyRow && /https?:\/\//i.test(dependency))
        problem(
          file,
          line,
          'Links and Dependencies expect record IDs. Move the address below the record fields and label it “Website” to keep it in your notes.',
        )
      if (!linked)
        problem(file, line, 'A dependency is missing its matching record ID in the selected files.')
      return linked
    })
    return { ...record, source: { ...record.source }, id: ids[index], revision: 1, links }
  })
}

export function preparePlanImport(files: readonly PlanFile[]) {
  checkFileNames(files)
  let totalText = 0
  for (const file of files) {
    totalText += file.text.length
    if (totalText > textLimit) throw new Error('Choose files with up to 100,000 characters combined.')
    if (invalidBody.test(file.text)) throw new Error(`${file.name} contains unsupported control characters.`)
    if (!file.text.trim()) throw new Error(`${file.name} is empty. Add a record or choose a different file.`)
  }

  const prepared = files.map((file) =>
    /\.csv$/i.test(file.name) ? prepareCsv(file) : { name: file.name, ...parseNotes(file) },
  )
  const count = prepared.reduce(
    (count, file) => count + ('rows' in file ? file.rows.length : file.records.length),
    0,
  )
  if (count > itemLimit) throw new Error('Import up to 100 records at a time.')
  const ids = Array.from({ length: count }, () => crypto.randomUUID())
  const first = prepared[0]
  const rawName = ('heading' in first && first.heading?.trim()) || filenameStem(first.name)
  const name = rawName
    .slice(0, 48)
    .replace(/[\ud800-\udbff]$/, '')
    .trimEnd()
  const mappings: CsvMapping[] = prepared.flatMap((file) =>
    'columns' in file ? [{ name: file.name, columns: file.columns.map((column) => ({ ...column })) }] : [],
  )

  function preview(matches?: Matches): PlanImport {
    const records: RecordDraft[] = []
    const files: FileMapping[] = []
    for (const file of prepared) {
      if ('rows' in file) {
        const keys = matches?.get(file.name) ?? file.columns.map((column) => column.match)
        const mapped = mapCsv(file, keys)
        records.push(...mapped.records)
        files.push({ name: file.name, count: mapped.records.length, columns: mapped.columns })
      } else {
        records.push(...file.records)
        files.push({ name: file.name, count: file.records.length })
      }
    }
    return { name, items: resolveLinks(records, ids), files }
  }

  return { name, mappings, preview }
}

export function parsePlanFiles(files: readonly PlanFile[]): PlanImport {
  return preparePlanImport(files).preview()
}
