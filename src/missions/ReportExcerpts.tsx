import { useId, useLayoutEffect, useRef, useState } from 'react'
import { ChevronDown, X } from 'lucide-react'
import {
  excerptLength,
  excerptLimit,
  reviewLimit,
  reviewText,
  selection,
  type Excerpt,
  type MissionReportData,
} from './buildMissionReport'

type Props = {
  report: MissionReportData
  excerpts: Excerpt[]
  change: (next: Excerpt[]) => void
}

function Passage({
  stage,
  result,
  include,
}: {
  stage: number
  result: string
  include: (range: Excerpt) => void
}) {
  const source = useRef<HTMLTextAreaElement>(null)
  const hint = useId()
  const text = reviewText(result)
  const [length, setLength] = useState(0)
  // Native readOnly prevents Shift+Arrow selections in Chromium on macOS.
  // Keep its text cursor, block edits and always slice the immutable result.
  useLayoutEffect(() => {
    const el = source.current!
    el.closest('.mr-passages')?.scrollIntoView({ block: 'nearest' })
    const block = (e: Event) => e.preventDefault()
    el.addEventListener('beforeinput', block)
    return () => el.removeEventListener('beforeinput', block)
  }, [])
  function measure(input: HTMLTextAreaElement) {
    const { selectionStart: start, selectionEnd: end } = input
    const size = end - start
    setLength(!size || size > excerptLength || selection(text, start, end) ? size : -1)
  }
  function add() {
    const input = source.current!
    const { selectionStart: start, selectionEnd: end } = input
    if (input.value === text && selection(text, start, end)) include({ stage, start, end })
    else {
      input.focus()
      setLength(0)
    }
  }
  return (
    <>
      <textarea
        aria-readonly="true"
        inputMode="none"
        autoComplete="off"
        autoCorrect="off"
        onChange={() => {}}
        onPaste={(e) => e.preventDefault()}
        onDrop={(e) => e.preventDefault()}
        aria-label="Stage result"
        aria-describedby={hint}
        ref={source}
        value={text}
        spellCheck={false}
        onSelect={(e) => measure(e.currentTarget)}
        onBlur={(e) => measure(e.currentTarget)}
      />
      <div className="mr-actions">
        <span id={hint} className={length < 0 || length > excerptLength ? 'ms-danger' : 'ms-muted'}>
          {length < 0
            ? 'Select complete, nonblank text.'
            : length
              ? length + ' / ' + excerptLength + ' selected'
              : 'Select up to ' + excerptLength + ' characters'}
        </span>
        <button className="btn" type="button" disabled={length < 1 || length > excerptLength} onClick={add}>
          Add excerpt
        </button>
      </div>
      {text.includes('�') && <p className="ms-muted">Hidden controls or invalid characters appear as �.</p>}
      {result.length > reviewLimit && (
        <p className="ms-muted">Showing only the first {reviewLimit.toLocaleString()} characters.</p>
      )}
    </>
  )
}

export default function ReportExcerpts({ report, excerpts, change }: Props) {
  const [open, setOpen] = useState(false)
  const [stage, setStage] = useState<number>()
  const toggle = useRef<HTMLButtonElement>(null)
  const eligible = report.stages.filter((s) => s.result)
  if (!eligible.length) return null
  const choices = eligible.filter((s) => !excerpts.some((x) => x.stage === s.number))
  const current = choices.find((s) => s.number === stage) ?? choices[0]
  function update(next: Excerpt[]) {
    change(next)
    setOpen(false)
    toggle.current?.focus()
  }
  return (
    <div className="mr-excerpts">
      <div className="ms-row ms-wrap">
        <button
          type="button"
          className="ms-link"
          aria-expanded={open}
          ref={toggle}
          onClick={() => setOpen(!open)}
        >
          Review excerpts <ChevronDown size={14} aria-hidden="true" />
        </button>
        {excerpts.map((entry) => (
          <button
            type="button"
            aria-label={'Remove excerpt for stage ' + entry.stage}
            key={entry.stage}
            className="mr-chip"
            onClick={() => update(excerpts.filter((e) => e !== entry))}
          >
            Stage {entry.stage} <X size={13} aria-hidden="true" />
          </button>
        ))}
      </div>
      {open && (
        <div className="mr-passages">
          {current && excerpts.length < excerptLimit ? (
            <>
              <p>Select only the text you want to share. Check for secrets and private paths.</p>
              <label className="ms-field">
                Completed result
                <select value={current.number} onChange={(e) => setStage(Number(e.target.value))}>
                  {choices.map((s) => (
                    <option value={s.number} key={s.number}>
                      Stage {s.number} · Agent {s.agent}
                    </option>
                  ))}
                </select>
              </label>
              <Passage
                key={current.number}
                stage={current.number}
                result={current.result!}
                include={(range) => update([...excerpts, range])}
              />
            </>
          ) : (
            <p>One excerpt per stage, up to {excerptLimit} stages. Remove an excerpt to change it.</p>
          )}
        </div>
      )}
    </div>
  )
}
