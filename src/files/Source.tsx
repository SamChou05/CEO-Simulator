import { PureComponent, useEffect, useMemo, useRef, useState } from 'react'
import Markdown from 'react-markdown'
import {
  BookOpen,
  Check,
  ChevronDown,
  ChevronUp,
  Code2,
  ListPlus,
  Plus,
  Search,
  TriangleAlert,
  X,
} from 'lucide-react'
import Lines, { type Target } from './Lines'
import type { SearchHit } from './RepositorySearch'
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
  excerpts: Excerpt[]
  hit?: SearchHit
  archived: boolean
  checking: boolean
  draft: (selection: Selection) => void
}

const hitLimit = 10000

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

export default function Source({ source, excerpts, hit, archived, checking, draft }: Props) {
  const { path, text, truncated } = source
  const lines = useMemo(() => sourceLines(text), [text])
  const [rendered, setRendered] = useState(false)
  const [term, setTerm] = useState('')
  const [index, setIndex] = useState(0)
  const partialLine = truncated && !/[\r\n]$/.test(text)
  const [initial] = useState(() => locate(lines, partialLine, hit))
  const [anchor, setAnchor] = useState(initial?.line || 0)
  const [cursor, setCursor] = useState(initial?.line || 0)
  const [jump, setJump] = useState<Target | undefined>(initial)
  const input = useRef<HTMLInputElement>(null)
  const root = useRef<HTMLDivElement>(null)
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

  useEffect(() => {
    function find(event: KeyboardEvent) {
      if (
        !(event.metaKey || event.ctrlKey) ||
        event.key.toLowerCase() !== 'f' ||
        event.altKey ||
        event.shiftKey
      )
        return
      if (!root.current?.getClientRects().length) return
      event.preventDefault()
      setRendered(false)
      requestAnimationFrame(() => input.current?.select())
    }
    window.addEventListener('keydown', find)
    return () => window.removeEventListener('keydown', find)
  }, [])

  return (
    <div className="files-source" ref={root} inert={checking} aria-busy={checking}>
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
          <small>
            {lines.length.toLocaleString()}
            {truncated ? '+' : ''} {lines.length === 1 ? 'line' : 'lines'}
          </small>
        )}
        {rendered && <small>Markdown preview</small>}
        {markdown && (
          <button
            className="btn files-mode"
            disabled={!canRender}
            title={
              canRender
                ? 'Switch between Markdown and source'
                : 'Rendering requires a complete document under 64K characters'
            }
            onClick={() => setRendered(!rendered)}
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
      {hit && !initial && !start && (
        <div role="status" className="files-warning">
          <TriangleAlert size={14} />
          The file changed. Search again to locate this match.
        </div>
      )}
      {truncated && (
        <div role="status" className="files-warning">
          <TriangleAlert size={14} />
          Partial file. Find and selection cover the first 256 KiB.
        </div>
      )}
      {rendered ? (
        <Rendered text={text} />
      ) : (
        <Lines lines={lines} choose={choose} start={start} end={end} target={hits[index] || jump} />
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
          {reason && (
            <span role="status" className="files-limit">
              {reason}
            </span>
          )}
          <div className="files-actions">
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
                disabled={!pick}
                title={
                  warning ||
                  (start ? 'Use selected lines as task context' : 'Select a line number to include source')
                }
                onClick={() => pick && draft({ excerpt: pick, add: false })}
              >
                <Plus size={14} />
                New task
              </button>
            )}
          </div>
        </div>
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
