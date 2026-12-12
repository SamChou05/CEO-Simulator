import { useLayoutEffect, useRef, useState } from 'react'
import { checkFileEvidence, type FileEvidenceCheck } from './files/provenance'
import type { Project, Action } from './types'
import type { useTaskDraft } from './useTaskDraft'

type Form = ReturnType<typeof useTaskDraft>
type Review = { result: FileEvidenceCheck; send: () => void }

// The reviewed context and its authorization last only for one draft in
// one checkout. A late read must never submit an edited or abandoned form.
export function useFileReview(p: Project, form: Form, act: Action, foreground = true) {
  const evidence = form.fileEvidence
  const [review, setReview] = useState<Review>()
  const [reading, setReading] = useState(false)
  const active = useRef<symbol | undefined>(undefined)
  const selected = p.workers.find((w) => w.id === form.worker)
  const source = evidence && p.workers.find((w) => w.id === evidence.worker)
  const location =
    evidence &&
    JSON.stringify([
      p.id,
      p.cwd,
      p.demo,
      selected?.id,
      selected?.cwd,
      selected?.archived,
      source?.id,
      source?.cwd,
      source?.archived,
    ])
  useLayoutEffect(() => {
    if (!evidence) return
    setReview(undefined)
    setReading(false)
    return () => {
      active.current = undefined
    }
  }, [form.draft, location, evidence, foreground])

  async function verify(send: () => void) {
    if (!foreground) return
    if (!evidence) return send()
    if (active.current || review) return
    const token = Symbol()
    active.current = token
    setReading(true)
    let result: FileEvidenceCheck
    try {
      result = await checkFileEvidence(act, p, form.worker, evidence, form.content.context)
    } catch {
      result = {
        status: 'unavailable',
        message: 'Could not read the cited files. Review the captured context.',
      }
    }
    if (active.current !== token) return
    active.current = undefined
    setReading(false)
    if (result.status === 'current') send()
    else setReview({ result, send })
  }
  const notice = reading ? (
    <p role="status" className="rd-muted">
      Checking cited lines…
    </p>
  ) : (
    review && <SourceReview review={review} form={form} close={() => setReview(undefined)} />
  )
  return { verify, notice, blocked: reading || !!review }
}

function SourceReview({ review, form, close }: { review: Review; form: Form; close: () => void }) {
  const { refresh, message, status } = review.result
  const region = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    region.current?.focus()
  }, [])
  return (
    <div ref={region} tabIndex={-1} className="rd-box rd-callout" role="alert">
      <strong>Review source excerpts</strong>
      <span>{message}</span>
      {refresh && (
        <details>
          <summary>Preview refreshed context</summary>
          <textarea
            readOnly
            aria-label="Updated assignment context"
            rows={6}
            value={refresh.context}
            style={{ width: '100%', boxSizing: 'border-box' }}
          />
        </details>
      )}
      {status !== 'checkout' && (
        <span className="rd-muted">Keep captured context sends your current draft as it is.</span>
      )}
      <div className="rd-inline rd-wrap">
        {refresh && (
          <button
            type="button"
            className="rd-btn rd-mini"
            onClick={() => {
              form.update({
                content: { ...form.content, context: refresh.context },
                fileEvidence: refresh.fileEvidence,
              })
              close()
            }}
          >
            Use refreshed context
          </button>
        )}
        {status !== 'checkout' && (
          <button
            type="button"
            className="rd-btn rd-mini"
            onClick={() => {
              close()
              review.send()
            }}
          >
            Keep captured context
          </button>
        )}
        <button type="button" className="rd-link" onClick={close}>
          Back to editing
        </button>
      </div>
    </div>
  )
}
