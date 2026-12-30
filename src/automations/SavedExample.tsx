import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { X } from 'lucide-react'
import { deskRequest } from '../desks/data'
import type { Observation } from './model'

type Report = { fields: string[]; inputs: string[]; output: string }
type Props = { space: string; example?: Observation; label?: string; close: () => void }

export default function SavedExample({ space, example, label, close }: Props) {
  const box = useRef<HTMLDialogElement>(null)
  const [report, setReport] = useState<Report>()
  const [error, fail] = useState('')
  const [attempt, retry] = useState(0)
  const id = example?.id
  const revision = example?.revision

  useLayoutEffect(() => {
    const dialog = box.current!
    dialog.showModal()
    return () => dialog.close()
  }, [])

  useEffect(() => {
    if (!id) return
    const controller = new AbortController()
    const timer = window.setTimeout(() => {
      controller.abort()
      fail('Opening the saved example timed out.')
    }, 15000)
    deskRequest('/automations', { space, action: 'example', id }, controller.signal)
      .then(({ result }) => {
        if (controller.signal.aborted) return
        if (result.id !== id || result.revision !== revision) throw Error('The saved example changed.')
        setReport(result)
      })
      .catch((cause) => {
        if (!controller.signal.aborted)
          fail(cause instanceof Error ? cause.message : 'Could not open this example.')
      })
      .finally(() => window.clearTimeout(timer))
    return () => {
      window.clearTimeout(timer)
      controller.abort()
    }
  }, [space, id, revision, attempt])

  return (
    <dialog
      ref={box}
      className="automation-example"
      aria-label="Saved example"
      onKeyDown={(event) => {
        event.stopPropagation()
        if (event.key === 'Escape' && !event.nativeEvent.isComposing) {
          event.preventDefault()
          if (!event.repeat) close()
        }
      }}
      onCancel={(event) => {
        event.stopPropagation()
        event.preventDefault()
        close()
      }}
    >
      <div className="automation-row">
        <h2>Saved example</h2>
        <button className="icon-btn" aria-label="Close example" type="button" onClick={close}>
          <X size={18} aria-hidden="true" />
        </button>
      </div>
      {!example ? (
        <p role="status">This example is no longer available.</p>
      ) : (
        <>
          <h3>{label}</h3>
          {error ? (
            <div className="automation-row">
              <p role="alert">{error}</p>
              <button
                type="button"
                className="btn"
                onClick={() => {
                  fail('')
                  retry((n) => n + 1)
                }}
              >
                Try again
              </button>
            </div>
          ) : report ? (
            <>
              <p>Saved {new Date(example.createdAt).toLocaleString()} · For review only</p>
              <dl className="automation-previous">
                {report.fields.map((field, i) => (
                  <div key={i}>
                    <dt>{field}</dt>
                    <dd>{report.inputs[i]}</dd>
                  </div>
                ))}
              </dl>
              <h3>Saved report</h3>
              <pre tabIndex={0}>{report.output}</pre>
              {example.correction && (
                <>
                  <h3>Saved correction</h3>
                  <pre tabIndex={0}>{example.correction}</pre>
                </>
              )}
            </>
          ) : (
            <p role="status">Opening saved report…</p>
          )}
        </>
      )}
    </dialog>
  )
}
