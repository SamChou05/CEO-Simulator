import { useMemo } from 'react'
import { ChevronRight } from 'lucide-react'
import { decisionText } from '../../server/question-title.mjs'
import type { peerQuestion } from '../work/peerQuestion'
import { usePanel } from './context'

export function SharedDecisionPreview({
  peer,
  answer,
}: {
  peer: NonNullable<ReturnType<typeof peerQuestion>>
  answer: string
}) {
  const { p } = usePanel()
  const { issue, message } = peer
  const repeated = useMemo(
    () =>
      p.issues.some(
        (other) =>
          other !== issue &&
          other.kind === 'question' &&
          'peerQuestion' in other &&
          other.peerQuestion === true &&
          other.title === issue.title,
      ),
    [p.issues, issue],
  )
  const shortened = issue.title !== message.text
  const text = answer.trim()
  return (
    <div className="rd-stack rd-tight">
      {(shortened || repeated) && (
        <p className="rd-muted">
          {shortened && 'The brief uses a shorter question. '}
          {repeated && 'Another peer question has the same title. '}
          Say which case your answer covers.
        </p>
      )}
      <details className="rd-deps">
        <summary>
          Preview shared decision <ChevronRight size={14} />
        </summary>
        <div className="rd-box">
          {text ? (
            <p className="rd-copy">{decisionText(issue.title, text)}</p>
          ) : (
            <p className="rd-muted">Enter an answer to preview what Send answer adds to the project brief.</p>
          )}
        </div>
      </details>
    </div>
  )
}
