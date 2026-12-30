import { useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { Download, FilePlus2, FolderOpen, Upload } from 'lucide-react'
import { draftCopyName, outputNameByteLimit, readDraftFile, routineOutputName } from './draftFiles'
import './draft-revision.css'
import './draft-files.css'

type Copy = { name: string; text: string }
type SaveHandler = { postMessage: (copy: Copy) => Promise<boolean> }

function FileDialog({
  title,
  close,
  children,
  busy,
}: {
  title: string
  close: () => void
  children: ReactNode
  busy?: boolean
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  useLayoutEffect(() => {
    const el = dialog.current!
    el.showModal()
    return () => el.close()
  }, [])
  return createPortal(
    <dialog
      ref={dialog}
      className="draft-review file-review"
      aria-label={title}
      onKeyDown={(e) => {
        e.stopPropagation()
        if (
          e.key === 'Enter' &&
          !e.repeat &&
          !e.nativeEvent.isComposing &&
          e.target instanceof HTMLInputElement &&
          e.target.type === 'text'
        ) {
          e.preventDefault()
          e.currentTarget.querySelector<HTMLButtonElement>('footer .primary')?.click()
        }
      }}
      onCancel={(e) => {
        if (e.target !== e.currentTarget) return
        e.preventDefault()
        if (!busy) close()
      }}
    >
      {children}
    </dialog>,
    document.body,
  )
}

const invalidName = /[\\/:\p{Cc}\p{Bidi_Control}\u2028\u2029\ud800-\udfff]/u

export function OpenDraft({
  files,
  start,
  close,
}: {
  files: File[]
  start: (copy: Copy) => void
  close: () => void
}) {
  const [source, set] = useState<Copy>()
  const [error, fail] = useState('')
  const [reading, wait] = useState(false)
  const [writing, write] = useState(false)
  const [title, name] = useState('')
  const picker = useRef<HTMLInputElement>(null)
  const preview = useRef<HTMLPreElement>(null)
  const generation = useRef(0)
  const badTitle = invalidName.test(title)
  useLayoutEffect(() => {
    if (files.length) void read(files)
  }, [files])
  useLayoutEffect(() => {
    // A new file may share the previous name. Reset only on successful reads.
    if (preview.current) preview.current.scrollTop = 0
  }, [source])
  async function read(files: FileList | File[] | null) {
    if (!files?.length) return
    const ticket = ++generation.current
    const file = files[0]
    fail('')
    wait(true)
    try {
      if (files.length !== 1) throw Error('Choose one document at a time.')
      const copy = await readDraftFile(file)
      if (ticket === generation.current) set(copy)
    } catch (e) {
      if (ticket === generation.current)
        fail(e instanceof Error ? e.message : 'Could not open that file. Try again.')
    } finally {
      if (ticket === generation.current) wait(false)
    }
  }
  return (
    <FileDialog title="Open a draft" close={close}>
      <header>
        <FolderOpen size={18} />
        <h2>Open a draft</h2>
      </header>
      <div className="revision-controls">
        <button aria-pressed={!writing} onClick={() => write(false)}>
          From a file
        </button>
        <button aria-pressed={writing} onClick={() => write(true)}>
          Blank draft
        </button>
      </div>
      {writing ? (
        <>
          <label>
            Draft name
            <input
              autoFocus
              type="text"
              placeholder="Project brief"
              value={title}
              onChange={(e) => name(e.target.value)}
              maxLength={160}
            />
          </label>
          {badTitle && <p role="alert">Use a name without slashes, colons or control characters.</p>}
          <p>Start writing in a new chat. Your draft stays on this device until you choose to share text.</p>
        </>
      ) : (
        <>
          <input
            type="file"
            hidden
            ref={picker}
            aria-label="Select draft file"
            accept=".txt,.md,.markdown"
            onChange={(e) => {
              void read(e.target.files)
              e.target.value = ''
            }}
          />
          <div
            className="file-picker"
            onDragOver={(e) => e.preventDefault()}
            onDrop={(e) => {
              e.preventDefault()
              void read(e.dataTransfer.files)
            }}
          >
            {source ? (
              <>
                <div>
                  <strong dir="auto">{source.name}</strong>
                  <button className="btn" onClick={() => picker.current?.click()}>
                    Change file
                  </button>
                </div>
                <pre ref={preview} tabIndex={0}>
                  {source.text || <span>Empty document</span>}
                </pre>
              </>
            ) : (
              <button className="file-drop" onClick={() => picker.current?.click()}>
                <Upload size={22} />
                <strong>{reading ? 'Reading…' : 'Choose a file or drop it here'}</strong>
                <span>Plain text or Markdown · UTF-8 · Up to 100,000 characters</span>
              </button>
            )}
          </div>
          {error && (
            <p role="alert">
              {error} {source && 'The preview still shows the previous file.'}
            </p>
          )}
          <p>
            Relay keeps a local copy in a new chat. The original file stays untouched. Nothing goes to Codex
            when you open it.
          </p>
        </>
      )}
      <footer>
        <button className="btn" onClick={close}>
          Cancel
        </button>
        {writing ? (
          <button
            className="btn primary"
            disabled={!title.trim() || badTitle}
            onClick={() => start({ name: title.trim(), text: '' })}
          >
            <FilePlus2 size={15} /> Create draft
          </button>
        ) : (
          <button
            className="btn primary"
            disabled={!source || reading}
            onClick={() => source && start(source)}
          >
            {source && reading ? 'Reading…' : source && error ? 'Open previous copy' : 'Open copy'}
          </button>
        )}
      </footer>
    </FileDialog>
  )
}

function download({ name, text }: Copy) {
  const url = URL.createObjectURL(
    new Blob([text], {
      type: name.endsWith('.md') ? 'text/markdown;charset=utf-8' : 'text/plain;charset=utf-8',
    }),
  )
  const link = document.createElement('a')
  link.href = url
  link.download = name
  document.body.append(link)
  try {
    link.click()
  } finally {
    link.remove()
    window.setTimeout(() => URL.revokeObjectURL(url), 30000)
  }
}

export function SaveDraft({
  text,
  source,
  output,
  close,
}: {
  text: string
  source?: string
  output?: { title: string; saved: boolean }
  close: (message?: string) => void
}) {
  const initial = output ? routineOutputName(output.title) : source ? draftCopyName(source) : 'Relay draft.md'
  const [name, type] = useState(initial.slice(0, initial.lastIndexOf('.')))
  const [ext, format] = useState(initial.endsWith('.md') ? '.md' : '.txt')
  const [busy, wait] = useState(false)
  const [error, fail] = useState('')
  const nameField = useRef<HTMLInputElement>(null)
  useLayoutEffect(() => {
    // Disabling the controls while a native panel is open can drop focus.
    // On retry leave a deliberately focused preview alone.
    if (!busy && document.activeElement === document.body) nameField.current?.focus()
  }, [busy])
  const title = name.trim() + ext
  const problem =
    !name.trim() ||
    invalidName.test(name) ||
    title.startsWith('.') ||
    title.length > 200 ||
    (output && new TextEncoder().encode(title).length > outputNameByteLimit)
      ? 'Use a short file name without a leading dot, slashes, colons or control characters.'
      : /[\0\ud800-\udfff]/u.test(text)
        ? 'Remove invalid characters before saving a copy.'
        : text.length > 100000
          ? 'Shorten the draft to 100,000 characters to save a copy.'
          : ''
  async function save() {
    if (busy || problem) return
    wait(true)
    fail('')
    try {
      const native = (window as Window & { webkit?: { messageHandlers?: { saveDraft?: SaveHandler } } })
        .webkit?.messageHandlers?.saveDraft
      const copy = { name: title, text }
      if (native) {
        if (await native.postMessage(copy)) close('Copy saved.')
        else wait(false)
      } else {
        download(copy)
        close('Copy prepared for download.')
      }
    } catch {
      wait(false)
      fail('Could not save a copy. Try a different name or location.')
    }
  }
  return (
    <FileDialog title="Save a copy" close={close} busy={busy}>
      <header>
        <Download size={18} />
        <h2>Save a copy</h2>
      </header>
      {output && (
        <p className="file-output-source">
          <span>{output.saved ? 'Saved output' : 'Current output'}</span>
          <strong dir="auto">{output.title.trim() || 'Untitled entry'}</strong>
        </p>
      )}
      <div className="file-output">
        <label>
          File name
          <input
            ref={nameField}
            type="text"
            value={name}
            onChange={(e) => type(e.target.value)}
            disabled={busy}
          />
        </label>
        <label>
          Format
          <select value={ext} onChange={(e) => format(e.target.value)} disabled={busy}>
            <option value=".txt">Plain text (.txt)</option>
            <option value=".md">Markdown (.md)</option>
          </select>
        </label>
      </div>
      <pre tabIndex={0}>{text || <span>Empty document</span>}</pre>
      {output ? (
        <p>
          Only the previewed output goes into <strong dir="auto">{title}</strong>. Inputs stay in Relay.
        </p>
      ) : (
        <p>
          Only the text shown goes into <strong dir="auto">{title}</strong>. Chat messages and earlier
          versions stay in Relay.
        </p>
      )}
      {(problem || error) && <p role="alert">{problem || error}</p>}
      <footer>
        <button className="btn" disabled={busy} onClick={() => close()}>
          Cancel
        </button>
        <button className="btn primary" disabled={busy || !!problem} onClick={save}>
          Save copy
        </button>
      </footer>
    </FileDialog>
  )
}
