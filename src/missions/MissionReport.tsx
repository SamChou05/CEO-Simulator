import { useId, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react'
import { Copy, Download, FileText, X } from 'lucide-react'
import type { MissionProject } from './plan'
import { buildMissionReport, reportMarkdown, sameReport, type ReportOptions } from './buildMissionReport'
import ReportExcerpts from './ReportExcerpts'
import './missionReport.css'

type Props = { p: MissionProject; run: string; offline: boolean }

function download(text: string) {
  const url = URL.createObjectURL(new Blob([text], { type: 'text/markdown;charset=utf-8' }))
  try {
    const a = document.createElement('a')
    a.download = 'relay-mission-summary.md'
    a.href = url
    a.click()
  } finally {
    setTimeout(() => URL.revokeObjectURL(url), 1000)
  }
}

function Preview({ p, run, offline, close }: Props & { close: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null)
  const preview = useRef<HTMLTextAreaElement>(null)
  const revealExcerpt = useRef(false)
  const refresh = useRef<HTMLButtonElement>(null)
  const dismiss = useRef<HTMLButtonElement>(null)
  const title = useId()
  const live = useMemo(() => buildMissionReport(p, run, offline), [p, run, offline])
  const [report, setReport] = useState(live)
  const [changed, setChanged] = useState(false)
  const [options, setOptions] = useState<ReportOptions>(() => ({ captured: Date.now() }))
  const [notice, setNotice] = useState('')
  const [copying, setCopying] = useState(false)
  const stale = changed || !report || !live || !sameReport(report, live)
  const text = stale ? '' : reportMarkdown(report, options)
  useLayoutEffect(() => {
    const el = dialog.current!
    el.showModal()
    return () => el.close()
  }, [])
  // Once an observed snapshot diverges, a later reversion cannot restore
  // consent. A refresh always starts with the privacy defaults again.
  useLayoutEffect(() => {
    if (stale) setChanged(true)
    // Disabled or removed controls send focus to body, where a second Tab
    // would reach the enclosing Missions panel instead of this preview.
    if (!dialog.current?.contains(document.activeElement)) {
      const target = stale && live && !copying ? refresh : stale ? dismiss : preview
      target.current?.focus()
    }
  }, [stale, copying, !!live])

  useLayoutEffect(() => {
    const box = preview.current
    if (box && revealExcerpt.current) {
      box.scrollIntoView({ block: 'nearest' })
      box.scrollTop = box.scrollHeight
    } else if (box) box.scrollTop = 0
    revealExcerpt.current = false
  }, [text])

  function key(event: KeyboardEvent<HTMLDialogElement>) {
    // Keep the outer panel's shortcuts and focus trap out of this dialog.
    event.stopPropagation()
    if (event.nativeEvent.isComposing) return
    if (event.key === 'Escape') {
      event.preventDefault()
      close()
    }
    if (event.key !== 'Tab') return
    const items = event.currentTarget.querySelectorAll<HTMLElement>(
      'button:enabled, textarea:enabled, input:enabled, select:enabled',
    )
    const first = items[0],
      last = items[items.length - 1]
    if ((event.shiftKey ? first : last) === document.activeElement) {
      event.preventDefault()
      ;(event.shiftKey ? last : first)?.focus()
    }
  }

  function change(next: ReportOptions) {
    setOptions(next)
    setNotice('')
  }
  async function exportText(copy: boolean) {
    if (!text || copying) return
    setNotice('')
    try {
      if (copy) {
        preview.current?.focus()
        setCopying(true)
        await navigator.clipboard.writeText(text)
        setNotice('Markdown copied.')
      } else {
        download(text)
        setNotice('Download requested.')
      }
    } catch {
      setNotice(
        copy
          ? 'Clipboard unavailable. Copy the selected preview manually.'
          : 'Download unavailable. Copy the preview instead.',
      )
      preview.current?.focus()
      preview.current?.select()
    } finally {
      setCopying(false)
    }
  }
  return (
    <dialog
      ref={dialog}
      className="ms-report"
      aria-labelledby={title}
      onKeyDown={key}
      onCancel={(e) => {
        e.preventDefault()
        close()
      }}
    >
      <div className="mr-heading">
        <FileText size={18} aria-hidden="true" />
        <h3 id={title}>Export summary</h3>
        <button ref={dismiss} type="button" className="icon-btn" aria-label="Close summary" onClick={close}>
          <X size={17} />
        </button>
      </div>
      <div className="mr-content">
        {stale ? (
          <div className="mr-changed">
            <p role="alert">
              {live
                ? 'Mission progress changed. Refresh to review the new summary without optional details.'
                : 'This mission is missing, ambiguous or too large to export.'}
            </p>
            {live && (
              <button
                type="button"
                className="btn"
                ref={refresh}
                disabled={copying}
                onClick={() => {
                  change({ captured: Date.now() })
                  setReport(live)
                  setChanged(false)
                }}
              >
                Refresh preview
              </button>
            )}
          </div>
        ) : (
          <>
            <p className="ms-muted">
              Goals and prompts stay out. Review names, links and selected text before sharing.
            </p>
            <fieldset className="mr-options" disabled={copying}>
              <legend className="ms-sr">Optional details</legend>
              {report.stages.some((s) => s.name) && (
                <label>
                  <input
                    type="checkbox"
                    checked={!!options.names}
                    onChange={(e) => change({ ...options, names: e.target.checked })}
                  />
                  Include agent names
                </label>
              )}
              {report.github && (
                <label>
                  <input
                    type="checkbox"
                    checked={!!options.github}
                    onChange={(e) => change({ ...options, github: e.target.checked })}
                  />
                  Include GitHub source
                </label>
              )}
              <ReportExcerpts
                report={report}
                excerpts={options.excerpts ?? []}
                change={(excerpts) => {
                  revealExcerpt.current = excerpts.length > (options.excerpts?.length ?? 0)
                  change({ ...options, excerpts })
                }}
              />
            </fieldset>
            <label className="ms-field mr-preview">
              Markdown preview
              <textarea ref={preview} readOnly spellCheck={false} value={text} />
            </label>
          </>
        )}
      </div>
      <div className="mr-footer">
        <p role="status" className="ms-muted">
          {!stale && notice}
        </p>
        <div className="mr-actions">
          <button type="button" className="btn" disabled={!text || copying} onClick={() => exportText(false)}>
            <Download size={14} aria-hidden="true" /> Download
          </button>
          <button
            type="button"
            className="btn primary"
            disabled={!text || copying}
            onClick={() => exportText(true)}
          >
            <Copy size={14} aria-hidden="true" /> Copy Markdown
          </button>
        </div>
      </div>
    </dialog>
  )
}

// No action or navigation callback. Opening this view cannot dispatch work.
export default function MissionReport(props: Props) {
  const [open, setOpen] = useState(false)
  const trigger = useRef<HTMLButtonElement>(null)
  function close() {
    setOpen(false)
    // Some browsers do not focus buttons on pointer activation.
    queueMicrotask(() => trigger.current?.focus())
  }
  return (
    <>
      <button
        ref={trigger}
        type="button"
        className="btn ms-export-report"
        aria-haspopup="dialog"
        onClick={() => setOpen(true)}
      >
        <FileText size={14} aria-hidden="true" /> Export summary
      </button>
      {open && <Preview {...props} close={close} />}
    </>
  )
}
