import { PureComponent, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import Markdown from 'react-markdown'
import {
  BookOpen,
  Check,
  ChevronDown,
  ChevronUp,
  Code2,
  Eye,
  Hash,
  ListPlus,
  PencilLine,
  Plus,
  Search,
  TriangleAlert,
  X,
} from 'lucide-react'
import { chord, displayKey, read } from '../preferences'
import GoToLine from './GoToLine'
import { DragToAgent } from './DragToAgent'
import type { DropScope } from './agentDrop'
import EditLines, { type EditTools } from './EditLines'
import { editWarning, type Edit } from './edit'
import { lineTarget, type FileLocation } from './location'
import Lines, { type Target } from './Lines'
import { filesTarget, selectField } from './paneFocus'
import { PinLines } from './LinePins'
import type { useFileShortcuts } from './shortcuts'
import type { SearchHit } from './RepositorySearch'
import type { Reading } from './FileTabs'
import { excerpt } from '../../server/files/excerpt.mjs'
import {
  addWarning,
  cite,
  contextLimit,
  sourceLines,
  unchanged,
  type Excerpt,
  type Preview,
  type Selection,
} from './excerpts'

type Props = {
  source: Preview
  prior?: Reading
  priorEdit?: Edit
  reading?: React.RefObject<Reading | null>
  shortcuts?: ReturnType<typeof useFileShortcuts>
  foreground: boolean
  reviewFirst?: boolean
  excerpts: Excerpt[]
  hit?: SearchHit
  location?: FileLocation
  archived: boolean
  checking: boolean
  draft: (selection: Selection) => void
  tools?: EditTools
  drop?: DropScope
}

const hitLimit = 10000

function reserved(key: string) {
  const prefs = read<{ keys?: Record<string, string> }>('relay:prefs', {})
  return Object.values(prefs?.keys ?? {}).includes(key)
}

function search(lines: string[], term: string) {
  const hits: Target[] = []
  if (!term) return hits
  const pattern = new RegExp(term.replace(/[.*+?^$()|[\]{}\\]/g, '\\$&'), 'giu')
  for (let i = 0; i < lines.length; i++) {
    let found
    while ((found = pattern.exec(lines[i]))) {
      hits.push({ line: i + 1, from: found.index, to: pattern.lastIndex })
      if (hits.length > hitLimit) return hits
    }
  }
  return hits
}

class Rendered extends PureComponent<{ text: string }> {
  state = { failed: false }
  static getDerivedStateFromError() {
    return { failed: true }
  }
  render() {
    if (this.state.failed)
      return <p className="files-notice">Cannot render this document. Switch to source to read it.</p>
    return (
      <article className="files-markdown" tabIndex={0} aria-label="Rendered Markdown">
        <Markdown
          skipHtml
          components={{
            a: ({ children }) => <span>{children}</span>,
            img: ({ alt }) => <span>{alt || 'Image'}</span>,
          }}
        >
          {this.props.text}
        </Markdown>
      </article>
    )
  }
}

function locate(lines: string[], partial: boolean, hit?: SearchHit): Target | undefined {
  if (!hit || hit.line > lines.length) return
  const from = hit.column - 1
  const length = hit.to - hit.from
  const actual = excerpt(lines[hit.line - 1], from, length, partial && hit.line === lines.length)
  if (actual.from === hit.from && actual.snippet === hit.snippet)
    return { line: hit.line, from, to: from + length }
}

function selectionWarning(path: string, archived: boolean, partial: boolean, length: number) {
  if (archived) return 'Restore this agent to assign a task.'
  // File scope is a comma-separated list of trimmed paths without escaping.
  if (path.includes(',') || path.trim() !== path)
    return 'Task scope cannot include paths with commas or outer spaces.'
  if (partial) return 'The last line is cut off. Select complete lines for a task.'
  if (!globalThis.crypto?.subtle) return 'Use localhost or HTTPS to verify source excerpts.'
  if (length > contextLimit) return 'Select up to 12,000 characters.'
  return ''
}

export default function Source({
  source,
  prior,
  priorEdit,
  reading,
  shortcuts,
  foreground,
  reviewFirst,
  excerpts,
  hit,
  location,
  archived,
  checking,
  draft,
  tools,
  drop,
}: Props) {
  const { path, text, truncated } = source
  const lines = useMemo(() => sourceLines(text), [text])
  const [restored] = useState(() => (prior && unchanged(source, prior.source) ? prior : undefined))
  const [rendered, setRendered] = useState(restored?.rendered ?? false)
  const [edit, setEdit] = useState<Edit | undefined>(() =>
    priorEdit && unchanged(source, priorEdit.pick.source) ? priorEdit : restored?.edit,
  )
  const [editing, setEditing] = useState(false)
  const editButton = useRef<HTMLButtonElement>(null)
  const [term, setTerm] = useState(restored?.term ?? '')
  const [index, setIndex] = useState(restored?.index ?? 0)
  const partialLine = truncated && !/[\r\n]$/.test(text)
  const [initial] = useState(() =>
    location ? lineTarget(location, lines, partialLine) : locate(lines, partialLine, hit),
  )
  const [anchor, setAnchor] = useState(restored?.anchor ?? initial?.rangeStart ?? initial?.line ?? 0)
  const [cursor, setCursor] = useState(restored?.cursor ?? initial?.line ?? 0)
  const [jump, setJump] = useState<Target | undefined>(initial)
  const input = useRef<HTMLInputElement>(null)
  const trigger = useRef<HTMLButtonElement>(null)
  const [going, setGoing] = useState(false)
  const goTitle = useMemo(
    () => (reserved('mod+g') ? 'Go to line' : 'Go to line (' + displayKey('mod+g') + ')'),
    [foreground],
  )
  const restore = useRef<() => void>(null)
  const root = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    if (restored)
      root.current?.querySelector('.files-code, .files-markdown')?.scrollTo(restored.left, restored.top)
  }, [restored])
  useLayoutEffect(() => {
    if (!reading) return
    const pane = root.current?.querySelector('.files-code, .files-markdown')
    reading.current = {
      source,
      edit,
      rendered,
      term,
      index,
      anchor,
      cursor,
      top: pane?.scrollTop ?? 0,
      left: pane?.scrollLeft ?? 0,
    }
  }, [reading, source, rendered, term, index, anchor, cursor, edit])
  const hits = useMemo(() => search(lines, term), [lines, term])
  const count = Math.min(hits.length, hitLimit)
  const start = Math.min(anchor, cursor)
  const end = Math.max(anchor, cursor)
  const snippet = useMemo(() => (start ? lines.slice(start - 1, end).join('\n') : ''), [lines, start, end])
  const partial = partialLine && end === lines.length
  const warning = selectionWarning(path, archived, partial, snippet.length)
  const pick = useMemo(
    () => (start && !warning ? cite(source, start, end, snippet) : undefined),
    [source, start, end, snippet, warning],
  )
  const added =
    pick && excerpts.some((item) => item.citation === pick.citation && unchanged(source, item.source))
  const reason = pick && !added ? addWarning(excerpts, pick) : warning
  const directWarning = reviewFirst ? reason : warning
  // Reuse the excerpt contract for small whole files. A missing selection
  // never means "send the first page" of a longer or partial file.
  const drag = useMemo(() => {
    if (!drop || warning) return
    if (start) return pick
    if (!truncated && text.length <= contextLimit) return cite(source, 1, lines.length, lines.join('\n'))
  }, [!!drop, start, pick, source, text, lines, truncated, warning])
  const editReason = edit
    ? ''
    : pick
      ? editWarning(pick)
      : warning || 'Select line numbers to propose an edit.'
  const markdown = /\.(md|markdown|mdown|mkd|mdx)$/i.test(path)
  const canRender = markdown && !truncated && text.length <= 65536

  function changeTerm(value: string) {
    setTerm(value)
    setIndex(0)
    setJump(undefined)
  }
  function move(direction: number) {
    if (count) setIndex((index + direction + count) % count)
  }
  function choose(line: number, extend: boolean) {
    setJump(undefined)
    if (!extend || !anchor) setAnchor(line)
    setCursor(line)
  }
  function editRange(which: 'start' | 'end', value: number) {
    if (!Number.isInteger(value) || value < 1 || value > lines.length) return
    if (value === (which === 'start' ? start : end)) return
    setAnchor(which === 'start' ? value : start)
    setCursor(which === 'end' ? value : end)
    changeTerm('')
    setJump({ line: value })
  }

  // Leave the mounted preview, selection and Find target untouched until Go.
  function openLine(origin: Element | null) {
    const pane = root.current?.querySelector<HTMLElement>('.files-code, .files-markdown')
    const top = pane?.scrollTop ?? 0
    const left = pane?.scrollLeft ?? 0
    restore.current = () => {
      pane?.scrollTo(left, top)
      const previous =
        origin instanceof HTMLElement && origin !== document.body && origin.isConnected
          ? origin
          : trigger.current
      previous?.focus({ preventScroll: true })
    }
    setGoing(true)
  }
  function dismissLine() {
    restore.current = null
    setGoing(false)
  }
  function go(start: number, end: number) {
    // The Go input unmounts before the virtual line buttons render.
    // Retain ownership of the user's request without moving outside Files.
    if (root.current?.closest('[data-files-docked="true"]')) root.current.focus({ preventScroll: true })
    dismissLine()
    setRendered(false)
    changeTerm('')
    setAnchor(start)
    setCursor(end)
    setJump({ line: end, rangeStart: start })
  }

  useLayoutEffect(() => {
    if (!going) {
      restore.current?.()
      restore.current = null
    }
  }, [going])

  useEffect(() => {
    if (!foreground || checking || editing) return
    function shortcut(event: KeyboardEvent) {
      if (event.defaultPrevented || event.isComposing || document.hidden) return
      const escape = going && event.key === 'Escape'
      const key = chord(event)
      if (!escape && key !== 'mod+f' && key !== 'mod+g') return
      const host = root.current
      if (!host?.getClientRects().length || host.closest('[inert], [hidden], [aria-hidden="true"]')) return
      if (!filesTarget(host, event.target)) return
      if (!escape && reserved(key)) return
      event.preventDefault()
      if (escape) setGoing(false)
      else if (key === 'mod+g') {
        if (going) host.querySelector<HTMLInputElement>('.files-go input')?.select()
        else openLine(document.activeElement)
      } else {
        if (going && host.closest('[data-files-docked="true"]')) host.focus({ preventScroll: true })
        dismissLine()
        setRendered(false)
        requestAnimationFrame(() => selectField(input.current))
      }
    }
    // Escape belongs to the prompt even if a click moved focus to the document.
    window.addEventListener('keydown', shortcut, going)
    return () => window.removeEventListener('keydown', shortcut, going)
  }, [foreground, checking, going, editing])

  return (
    <div
      className="files-source"
      data-editing={editing}
      ref={root}
      tabIndex={-1}
      inert={checking}
      aria-busy={checking}
      onScrollCapture={(event) => {
        const pane = event.target
        if (reading?.current && pane instanceof HTMLElement && pane.matches('.files-code,.files-markdown')) {
          reading.current.top = pane.scrollTop
          reading.current.left = pane.scrollLeft
        }
      }}
    >
      <div className="files-toolbar">
        {!rendered && (
          <div className="files-find">
            <div className="files-search">
              <Search size={14} />
              <input
                ref={input}
                aria-label="Find in file"
                placeholder="Find in file…"
                value={term}
                maxLength={256}
                onChange={(e) => changeTerm(e.target.value)}
                onKeyDown={(e) => {
                  if (e.nativeEvent.isComposing) return
                  if (e.key === 'Enter') move(e.shiftKey ? -1 : 1)
                  else if (e.key === 'Escape' && term) changeTerm('')
                  else return
                  e.preventDefault()
                }}
              />
              {term && (
                <button
                  className="icon-btn"
                  aria-label="Clear find"
                  onClick={() => {
                    changeTerm('')
                    input.current?.focus()
                  }}
                >
                  <X size={14} />
                </button>
              )}
            </div>
            {term && (
              <>
                <small role="status">
                  {count ? index + 1 + '/' + count + (hits.length > count ? '+' : '') : 'No matches'}
                </small>
                <button
                  className="icon-btn"
                  aria-label="Previous match"
                  title="Previous match"
                  disabled={!count}
                  onClick={() => move(-1)}
                >
                  <ChevronUp size={15} />
                </button>
                <button
                  className="icon-btn"
                  aria-label="Next match"
                  title="Next match"
                  disabled={!count}
                  onClick={() => move(1)}
                >
                  <ChevronDown size={15} />
                </button>
              </>
            )}
          </div>
        )}
        {!term && !rendered && (
          <small role="status">
            {jump?.rangeStart && (
              <span className="files-arrival">
                {start === end ? 'Line ' + end : 'Lines ' + start + '–' + end} selected ·{' '}
              </span>
            )}
            {lines.length.toLocaleString()}
            {truncated ? '+' : ''} {lines.length === 1 ? 'line' : 'lines'}
          </small>
        )}
        {rendered && <small>Markdown preview</small>}
        <button
          ref={trigger}
          className="btn files-go-button"
          aria-label="Go to line"
          title={goTitle}
          onClick={(e) => openLine(e.currentTarget)}
        >
          <Hash size={14} /> Go to line
        </button>
        {going && (
          <GoToLine count={lines.length} go={go} cancel={() => setGoing(false)} dismiss={dismissLine} />
        )}
        {markdown && (
          <button
            className="btn files-mode"
            disabled={!canRender}
            title={
              canRender
                ? 'Switch between Markdown and source'
                : 'Rendering requires a complete document under 64K characters'
            }
            onClick={() => {
              if (jump?.rangeStart) setJump({ line: jump.line })
              setRendered(!rendered)
            }}
          >
            {rendered ? (
              <>
                <Code2 size={14} />
                Source
              </>
            ) : (
              <>
                <BookOpen size={14} />
                Markdown
              </>
            )}
          </button>
        )}
      </div>
      {prior && !restored && !start && (
        <div role="status" className="files-warning">
          <TriangleAlert size={14} /> The file changed since you opened this tab. Select lines again.
        </div>
      )}
      {location && !initial && !start && (
        <div role="alert" className="files-warning">
          <TriangleAlert size={14} />
          The location is outside the loaded preview or points to an incomplete character or line. Choose a
          complete line with Go to line.
        </div>
      )}
      {hit && !initial && !start && (
        <div role="status" className="files-warning">
          <TriangleAlert size={14} />
          The file changed. Search again to locate this match.
        </div>
      )}
      {truncated && (
        <div role="status" className="files-warning">
          <TriangleAlert size={14} />
          Partial file. Find, Go to line and selection cover the first 256 KiB.
        </div>
      )}
      {rendered ? (
        <Rendered text={text} />
      ) : (
        <Lines
          lines={lines}
          choose={choose}
          start={start}
          end={end}
          cursor={cursor}
          target={hits[index] || jump}
        />
      )}
      {!rendered && (
        <div className="files-footer">
          {!start ? (
            <span>
              Select line numbers <span className="files-tip">· Shift-click to extend</span>
            </span>
          ) : (
            <div className="files-range">
              <span>Lines</span>
              <LineInput
                name="Start line"
                line={start}
                max={lines.length}
                change={(n) => editRange('start', n)}
              />
              <span>–</span>
              <LineInput name="End line" line={end} max={lines.length} change={(n) => editRange('end', n)} />
              {shortcuts && (
                <PinLines
                  key={start + ':' + end}
                  start={start}
                  end={end}
                  source={source}
                  shortcuts={shortcuts}
                />
              )}
              <button
                className="icon-btn"
                aria-label="Clear selection"
                title="Clear selection"
                onClick={() => choose(0, false)}
              >
                <X size={14} />
              </button>
            </div>
          )}
          {drop && drag && drag.context.length <= contextLimit && !editing && foreground && !checking && (
            <DragToAgent scope={drop} pick={drag} whole={!start} draft={draft} />
          )}
          {reason && (
            <span role="status" className="files-limit">
              {reason}
            </span>
          )}
          <div className="files-actions">
            {tools && (
              <button
                className="btn files-edit-button"
                ref={editButton}
                disabled={!!editReason}
                title={
                  editReason ||
                  (edit ? 'Resume ' + edit.pick.citation : 'Propose an edit or ask an agent for suggestions')
                }
                aria-label={edit ? 'Resume edit' : 'Edit lines'}
                onClick={() => {
                  if (!edit && pick)
                    setEdit({ pick, text: pick.snippet, note: '', remove: false, apply: false })
                  setEditing(true)
                }}
              >
                <PencilLine size={14} />
                {edit ? 'Resume edit' : 'Edit lines'}
              </button>
            )}
            <button
              className={'btn' + (excerpts.length && !added ? ' primary' : '')}
              aria-label="Add excerpt"
              disabled={!pick || added || !!reason}
              title={
                added
                  ? 'Already added'
                  : reason || 'Collect up to 6 excerpts across files for one task (12,000 characters total)'
              }
              onClick={() => pick && draft({ excerpt: pick, add: true })}
            >
              {added ? (
                <>
                  <Check size={15} />
                  Added
                </>
              ) : (
                <>
                  <ListPlus size={15} />
                  Add excerpt
                </>
              )}
            </button>
            {!excerpts.length && (
              <button
                className="btn primary"
                disabled={!pick || !!directWarning}
                title={
                  directWarning ||
                  (!start
                    ? 'Select a line number to include source'
                    : reviewFirst
                      ? 'Preview the goal and selected lines before editing a separate task'
                      : 'Use selected lines as task context')
                }
                onClick={() => pick && draft({ excerpt: pick, add: false })}
              >
                {reviewFirst ? <Eye size={14} /> : <Plus size={14} />}
                {reviewFirst ? 'Review excerpt' : 'New task'}
              </button>
            )}
          </div>
        </div>
      )}
      {editing && edit && tools && (
        <EditLines
          tools={tools}
          edit={edit}
          change={setEdit}
          foreground={foreground && !checking}
          close={(discard) => {
            if (root.current?.closest('[data-files-docked="true"]'))
              root.current.focus({ preventScroll: true })
            if (discard) setEdit(undefined)
            setEditing(false)
            requestAnimationFrame(() => {
              if (editButton.current?.getClientRects().length && filesTarget(editButton.current))
                editButton.current.focus({ preventScroll: true })
            })
          }}
        />
      )}
    </div>
  )
}

function LineInput({
  name,
  line,
  max,
  change,
}: {
  name: string
  line: number
  max: number
  change: (value: number) => void
}) {
  return (
    <input
      key={line}
      type="number"
      aria-label={name}
      min={1}
      max={max}
      defaultValue={line}
      onKeyDown={(e) => {
        if (e.key === 'Enter') e.currentTarget.blur()
      }}
      onBlur={(e) => {
        change(e.target.valueAsNumber)
        e.target.value = String(line)
      }}
    />
  )
}
