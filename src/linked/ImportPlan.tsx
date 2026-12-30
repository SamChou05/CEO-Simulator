import { usePasteLimit } from '../usePasteLimit'
import { Upload } from 'lucide-react'
import { useId, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { columnLabels, preparePlanImport, readPlanFiles, type ColumnKey } from './planFiles.js'
import type { Item, Kind } from './model'
import './import-plan.css'

type Props = { close: () => void; create: (name: string, items: Item[]) => Promise<void> }
type PreparedImport = ReturnType<typeof preparePlanImport>
type Preview = ReturnType<PreparedImport['preview']>
type Selection = {
  plan: PreparedImport
  matches: ReadonlyMap<string, readonly (ColumnKey | null)[]>
  generation: number
}

const labels: Record<Kind, string> = { plan: 'Plan', task: 'Task', update: 'Update' }
const nameLimit = 48
const columnPageSize = 40
const unsafeName = /[\p{Cc}\p{Cs}\p{Bidi_Control}\u2028\u2029]/u

function samplePlanFiles() {
  const plan = [
    'id,kind,title,body,date,owner,status,depends_on',
    'launch,plan,Launch Lantern Desk,A fictional launch for a desktop reading-list app.,2027-03-18,Mina,Planned,announcement',
    'announcement,task,Prepare the announcement,Have the draft ready for review seven days before launch.,2027-03-11,Noah,To do,',
    '',
  ].join('\n')
  const meeting = [
    '# Update: Lantern Desk client update',
    'ID: client-update',
    'Date: 2027-03-18',
    'Owner: Mina',
    'Status: Draft',
    'Links: launch, announcement',
    '',
    'We plan to launch Lantern Desk on March 18. The desktop app brings shared reading lists and saved references into one place.',
    '',
  ].join('\n')
  return [
    new File([plan], 'Lantern Desk launch (sample).csv', { type: 'text/csv' }),
    new File([meeting], 'Lantern Desk meeting (sample).md', { type: 'text/markdown' }),
  ]
}

function ColumnMapping({
  file: { name, columns },
  matches,
  disabled,
  change,
}: {
  file: PreparedImport['mappings'][number]
  matches?: readonly (ColumnKey | null)[]
  disabled: boolean
  change: (file: string, index: number, match: ColumnKey | null) => void
}) {
  const [page, setPage] = useState(0)
  const repeated = useMemo(() => {
    const seen = new Set<string>()
    const duplicates = new Set<string>()
    for (const { header } of columns) {
      if (seen.has(header)) duplicates.add(header)
      else seen.add(header)
    }
    return duplicates
  }, [columns])
  const start = page * columnPageSize
  const end = Math.min(start + columnPageSize, columns.length)

  return (
    <fieldset className="linked-import-mapping" disabled={disabled}>
      <legend dir="auto">{name}</legend>
      {columns.slice(start, end).map(({ header }, index) => {
        const position = start + index
        const label = !header
          ? `Column ${position + 1}`
          : repeated.has(header)
            ? `${header} · column ${position + 1}`
            : header
        return (
          <label key={position}>
            <span dir="auto">{label}</span>
            <select
              aria-label={`Map ${label}`}
              value={matches?.[position] ?? ''}
              onChange={(event) =>
                change(name, position, (event.currentTarget.value || null) as ColumnKey | null)
              }
            >
              <option value="">Source only</option>
              {Object.entries(columnLabels).map(([value, label]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </select>
          </label>
        )
      })}
      {columns.length > columnPageSize && (
        <div className="linked-import-mapping-nav">
          <button
            type="button"
            className="btn"
            aria-label={`Previous columns in ${name}`}
            disabled={page === 0}
            onClick={() => setPage(page - 1)}
          >
            Previous columns
          </button>
          <span role="status">
            Columns {start + 1}–{end} of {columns.length}
          </span>
          <button
            type="button"
            className="btn"
            aria-label={`Next columns in ${name}`}
            disabled={end === columns.length}
            onClick={() => setPage(page + 1)}
          >
            Next columns
          </button>
        </div>
      )}
    </fieldset>
  )
}

function ImportPreview({ preview, heading }: { preview: Preview; heading: string }) {
  const titles = new Map(preview.items.map(({ id, title }) => [id, title]))
  const itemsByFile = new Map<string, Item[]>()
  for (const item of preview.items) {
    const file = item.source?.file
    if (!file) continue
    const items = itemsByFile.get(file)
    if (items) items.push(item)
    else itemsByFile.set(file, [item])
  }

  return (
    <section className="linked-import-preview" aria-labelledby={heading}>
      <h3 id={heading}>Import preview</h3>
      {preview.files.map(({ name, count }) => (
        <section className="linked-import-file" key={name} aria-label={name}>
          <div className="linked-import-file-heading">
            <h4 dir="auto">{name}</h4>
            <span>{count === 1 ? '1 item' : `${count} items`}</span>
          </div>
          <ul className="linked-import-records">
            {itemsByFile.get(name)?.map(({ id, title, kind, date, owner, status, body, links, source }) => (
              <li key={id}>
                <div className="linked-import-record-title">
                  <span>{labels[kind]}</span>
                  <strong dir="auto">{title}</strong>
                </div>
                {(date || owner || status || links.length > 0) && (
                  <dl className="linked-import-fields">
                    {date && (
                      <div>
                        <dt>Date</dt>
                        <dd>
                          <time dateTime={date}>{date}</time>
                        </dd>
                      </div>
                    )}
                    {owner && (
                      <div>
                        <dt>Owner</dt>
                        <dd dir="auto">{owner}</dd>
                      </div>
                    )}
                    {status && (
                      <div>
                        <dt>Status</dt>
                        <dd dir="auto">{status}</dd>
                      </div>
                    )}
                    {links.length > 0 && (
                      <div>
                        <dt>Dependencies</dt>
                        <dd dir="auto">{links.map((id) => titles.get(id)).join(', ')}</dd>
                      </div>
                    )}
                  </dl>
                )}
                {source && (
                  <details>
                    <summary>
                      {body ? 'Details and source' : 'Original source'} · line {source.row}
                    </summary>
                    {body && (
                      <p className="linked-import-body-text" dir="auto">
                        {body}
                      </p>
                    )}
                    <pre aria-label="Original source" dir="auto" tabIndex={0}>
                      {source.text}
                    </pre>
                  </details>
                )}
              </li>
            ))}
          </ul>
        </section>
      ))}
    </section>
  )
}

export default function ImportPlan({ close, create }: Props) {
  const id = useId()
  const { onPasteCapture, pasteWarning } = usePasteLimit()
  const dialog = useRef<HTMLDialogElement>(null)
  const picker = useRef<HTMLInputElement>(null)
  const submit = useRef<HTMLButtonElement>(null)
  const generation = useRef(0)
  const creating = useRef(false)
  const [selection, setSelection] = useState<Selection>()
  const [editedName, setEditedName] = useState<string>()
  const [error, setError] = useState('')
  const [reading, setReading] = useState(false)
  const [saving, setSaving] = useState(false)
  const [dragging, setDragging] = useState(false)
  const review = useMemo(() => {
    if (!selection) return
    try {
      return { preview: selection.plan.preview(selection.matches) }
    } catch (failure) {
      return { error: failure instanceof Error ? failure.message : 'Could not preview this import.' }
    }
  }, [selection])
  const preview = review?.preview
  const name = editedName ?? preview?.name ?? selection?.plan.name ?? ''
  const title = name.trim()
  const badName = name.length > nameLimit || unsafeName.test(name)
  const issue = error || review?.error

  useLayoutEffect(() => {
    if (error && preview && !saving) submit.current?.focus()
  }, [error, preview, saving])

  useLayoutEffect(() => {
    const element = dialog.current!
    element.showModal()
    return () => {
      generation.current++
      element.close()
    }
  }, [])

  async function selectFiles(files: File[]) {
    if (!files.length || creating.current) return
    const ticket = ++generation.current
    setReading(true)
    setError('')
    setSelection(undefined)
    try {
      const input = await readPlanFiles(files)
      if (ticket !== generation.current) return
      const plan = preparePlanImport(input)
      const matches = new Map(
        plan.mappings.map(({ name, columns }) => [name, columns.map(({ match }) => match)]),
      )
      setSelection({ plan, matches, generation: ticket })
    } catch (failure) {
      if (ticket === generation.current)
        setError(failure instanceof Error ? failure.message : 'Could not read these files.')
    } finally {
      if (ticket === generation.current) setReading(false)
    }
  }

  function mapColumn(file: string, index: number, match: ColumnKey | null) {
    if (creating.current) return
    setError('')
    setSelection((current) => {
      const columns = current?.matches.get(file)
      if (!current || !columns) return current
      const matches = new Map(current.matches)
      matches.set(
        file,
        columns.map((other, position) => (position === index ? match : other)),
      )
      return { ...current, matches }
    })
  }

  async function createWorkspace() {
    const ticket = generation.current
    if (
      selection?.generation !== ticket ||
      !preview?.items.length ||
      !title ||
      badName ||
      reading ||
      creating.current
    )
      return
    creating.current = true
    setSaving(true)
    setError('')
    try {
      await create(title, preview.items)
    } catch (failure) {
      if (ticket !== generation.current) return
      creating.current = false
      setSaving(false)
      const reason = failure instanceof Error ? failure.message : 'Could not create the workspace.'
      setError(reason + ' Your preview is still here. Retry with Create workspace.')
    }
  }

  function cancel() {
    if (creating.current) return
    generation.current++
    close()
  }

  return createPortal(
    <dialog
      ref={dialog}
      className="linked-import"
      onPasteCapture={onPasteCapture}
      aria-labelledby={`${id}-title`}
      onKeyDown={(event) => event.stopPropagation()}
      onClick={(event) => event.stopPropagation()}
      onCancel={(event) => {
        event.preventDefault()
        cancel()
      }}
      onDragOver={(event) => {
        if (!event.dataTransfer.types.includes('Files')) return
        event.preventDefault()
        event.dataTransfer.dropEffect = creating.current ? 'none' : 'copy'
        setDragging(!creating.current)
      }}
      onDragLeave={(event) => {
        if (!(event.relatedTarget instanceof Node) || !event.currentTarget.contains(event.relatedTarget))
          setDragging(false)
      }}
      onDrop={(event) => {
        event.preventDefault()
        setDragging(false)
        void selectFiles(Array.from(event.dataTransfer.files))
      }}
    >
      {pasteWarning}
      <header>
        <Upload aria-hidden="true" size={18} />
        <h2 id={`${id}-title`}>Import a plan</h2>
      </header>
      <form
        onSubmit={(event) => {
          event.preventDefault()
          void createWorkspace()
        }}
      >
        <div className="linked-import-content">
          <div className="linked-import-picker" data-dragging={dragging || undefined}>
            <input
              type="file"
              ref={picker}
              aria-label="Choose plan files"
              accept=".csv,.md,.markdown,.txt"
              multiple
              hidden
              disabled={saving}
              onChange={(event) => {
                const files = Array.from(event.currentTarget.files ?? [])
                event.currentTarget.value = ''
                void selectFiles(files)
              }}
            />
            <button
              type="button"
              className="btn"
              autoFocus
              disabled={saving}
              onClick={() => picker.current?.click()}
            >
              {selection ? 'Choose different files' : 'Choose plan files'}
            </button>
            <p role="status">
              {reading
                ? 'Reading plan files…'
                : preview
                  ? `Review ${preview.items.length} ${preview.items.length === 1 ? 'item' : 'items'} before creating the workspace.`
                  : 'You can also drop CSV, Markdown, or plain text files here.'}
            </p>
            {!selection && !reading && (
              <button type="button" className="link" onClick={() => void selectFiles(samplePlanFiles())}>
                Try a sample plan
              </button>
            )}
          </div>
          <label className="linked-import-name">
            Workspace name
            <input
              type="text"
              value={name}
              maxLength={nameLimit}
              placeholder="Launch plan"
              required
              disabled={saving}
              aria-invalid={badName || undefined}
              aria-describedby={badName ? `${id}-name-error` : undefined}
              onChange={(event) => setEditedName(event.currentTarget.value)}
            />
          </label>
          {badName && (
            <p id={`${id}-name-error`} role="alert">
              Enter a plain workspace name up to 48 characters.
            </p>
          )}
          {selection && selection.plan.mappings.length > 0 && (
            <section className="linked-import-mappings" aria-labelledby={`${id}-mapping`}>
              <h3 id={`${id}-mapping`}>Column mapping</h3>
              <p>
                Each record keeps the full CSV row on this device, including columns marked “Source only”.
              </p>
              {selection.plan.mappings.map((file) => (
                <ColumnMapping
                  key={`${selection.generation}:${file.name}`}
                  file={file}
                  matches={selection.matches.get(file.name)}
                  disabled={saving}
                  change={mapColumn}
                />
              ))}
            </section>
          )}
          {preview && <ImportPreview preview={preview} heading={`${id}-preview`} />}
        </div>
        <footer>
          {issue && (
            <p role="alert" id={`${id}-issue`}>
              {issue}
            </p>
          )}
          <button type="button" className="btn" disabled={saving} onClick={cancel}>
            Cancel
          </button>
          <button
            ref={submit}
            type="submit"
            className="btn primary"
            aria-describedby={issue ? `${id}-issue` : undefined}
            disabled={!preview?.items.length || !title || badName || reading || saving}
          >
            {saving ? 'Creating workspace…' : 'Create workspace'}
          </button>
        </footer>
      </form>
    </dialog>,
    document.body,
  )
}
