import { useLayoutEffect, useRef, useState } from 'react'
import { checkFileEvidence, type FileEvidenceCheck } from './files/provenance'
import { unique } from './records'
import type { Project, Action } from './types'
import type { useTaskDraft } from './useTaskDraft'

type Form = ReturnType<typeof useTaskDraft>
type Review = { result: FileEvidenceCheck; send: () => void }

// The reviewed context and its authorization last only for one draft in
// one checkout. A late read must never submit an edited or abandoned form.
export function useFileReview(p: Project, form: Form, act: Action, foreground = true) {
  const reference = form.evidence
  const evidence =
    reference === undefined ||
    reference?.kind === 'files' ||
    (reference?.kind === 'review' && form.fileEvidence?.verifyDiff)
      ? form.fileEvidence
      : undefined
  const [review, setReview] = useState<Review>()
  const [reading, setReading] = useState(false)
  const active = useRef<symbol | undefined>(undefined)
  const selected = unique(p.workers, form.worker)
  const source = evidence && unique(p.workers, evidence.worker)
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
      // Files invalidates its checkout lifetime and reports a mismatch.
      // Only a Git question also relies on the current diff's branch.
      evidence.verifyDiff && [selected?.branch, source?.branch, p.branch],
    ])
  useLayoutEffect(() => {
    // Removing a reference must also dismiss a pending read or Keep action.
    setReview(undefined)
    setReading(false)
    if (!evidence) return
    return () => {
      active.current = undefined
    }
  }, [form.draft, location, evidence, foreground])

  async function verify(send: () => void, keeping = false) {
    if (!foreground || active.current || (!keeping && review)) return
    const approved = keeping ? review?.result.reviewId : undefined
    if (keeping && (!approved || !evidence)) return
    if (!evidence) return send()
    setReview(undefined)
    const token = Symbol()
    active.current = token
    setReading(true)
    let result: FileEvidenceCheck
    try {
      // Only legacy drafts store the cited blocks in the authored context.
      const text = reference ? reference.text : form.content.context
      result = await checkFileEvidence(act, p, form.worker, evidence, text)
    } catch {
      result = {
        status: 'unavailable',
        message: 'Could not read the cited files. Review the captured excerpts.',
      }
    }
    if (active.current !== token) return
    active.current = undefined
    setReading(false)
    if (result.status === 'current' || (approved && approved === result.reviewId)) return send()
    if (keeping && result.status === 'changed')
      result = { ...result, message: 'The source changed again. Review it before keeping this draft.' }
    setReview({ result, send })
  }
  const notice = reading ? (
    <p role="status" className="rd-muted">
      {evidence?.verifyDiff ? 'Checking the Git change…' : 'Checking cited lines…'}
    </p>
  ) : (
    review && (
      <SourceReview
        result={review.result}
        form={form}
        close={() => setReview(undefined)}
        keep={() => verify(review.send, true)}
      />
    )
  )
  return { verify, notice, blocked: reading || !!review }
}

function SourceReview({
  result,
  form,
  close,
  keep,
}: {
  result: FileEvidenceCheck
  form: Form
  close: () => void
  keep: () => void
}) {
  const { refresh, message, reviewId } = result
  const field = form.evidence ? 'reference' : 'context'
  const region = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    region.current?.focus()
  }, [])
  return (
    <div ref={region} tabIndex={-1} className="rd-box rd-callout" role="alert">
      <strong>{form.fileEvidence?.verifyDiff ? 'Review Git change' : 'Review source excerpts'}</strong>
      <span>
        {form.fileEvidence?.verifyDiff && result.status === 'checkout'
          ? 'The checkout no longer matches the selected agent. Refresh Changes before drafting again.'
          : message}
      </span>
      {refresh && (
        <details>
          <summary>Preview refreshed {field}</summary>
          <textarea
            readOnly
            aria-label={'Updated assignment ' + field}
            rows={6}
            value={refresh.context}
            style={{ width: '100%', boxSizing: 'border-box' }}
          />
        </details>
      )}
      {reviewId && (
        <span className="rd-muted">Keep checks the source again and sends the {field} as shown.</span>
      )}
      <div className="rd-inline rd-wrap">
        {refresh && (
          <button
            type="button"
            className="rd-btn rd-mini"
            onClick={() => {
              form.update({
                ...(form.evidence?.kind === 'files'
                  ? { evidence: { ...form.evidence, text: refresh.context, edited: refresh.edited } }
                  : { content: { ...form.content, context: refresh.context } }),
                fileEvidence: refresh.fileEvidence,
              })
              close()
            }}
          >
            Use refreshed {field}
          </button>
        )}
        {reviewId && (
          <button type="button" className="rd-btn rd-mini" onClick={keep}>
            {form.evidence ? 'Keep current reference' : 'Keep captured context'}
          </button>
        )}
        <button type="button" className="rd-link" onClick={close}>
          Back to editing
        </button>
      </div>
    </div>
  )
}
