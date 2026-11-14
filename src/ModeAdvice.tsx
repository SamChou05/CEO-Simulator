import type { Project } from './types'
import type { UsageSnapshot } from './usage/Usage'
import type { FirstMode } from './useFirstAssignment'

// A local cue about the stated goal only. The selected mode always wins.
function suggestion(goal: string) {
  if (/\b(?:solo|no review|without (?:a |an )?(?:plan|review)|do not|don't)\b/i.test(goal)) return
  if (
    /\b(?:plan (?:first|only|before)|propose (?:an? )?plan|break (?:it|this) down|split (?:this|the work) into)\b/i.test(
      goal,
    )
  )
    return 'Lead plans fits a request to agree on the steps first. Implementation waits for your approval.'
  if (
    goal.length <= 4000 &&
    /\b(?:second (?:opinion|reviewer)|independent (?:review|reviewer)|peer review|then review|review (?:it )?independently)\b/i.test(
      goal,
    )
  )
    return 'Build and review adds a separate reviewer for the second opinion you requested.'
}

export function ModeAdvice({
  p,
  text,
  mode,
}: {
  p: Project & { usage?: UsageSnapshot }
  text: string
  mode?: FirstMode
}) {
  const turns = p.usage?.limits?.turns
  const cap = Number.isSafeInteger(turns) && turns! > 0 ? turns : undefined
  const explanation = suggestion(text.trim())
  return (
    <details className="mode-advice">
      <summary>
        {mode === 'pair' ? '2 initial turns' : mode === 'lead' ? '1 planning turn' : '1 initial turn'} ·
        Compare modes
      </summary>
      <p>{explanation || 'Start solo for one focused task. It needs one worker and leaves review to you.'}</p>
      <p>
        Solo starts one task. A pair adds one reviewer turn. A lead starts with one plan and waits for
        approval before more work.
      </p>
      <p>
        {cap
          ? 'Each new task starts with ' + cap + ' available ' + (cap === 1 ? 'turn.' : 'turns.')
          : turns === 0
            ? 'No per-task turn limit is set.'
            : 'Turn limit unknown.'}{' '}
        Retries and follow-ups can use more turns. Token cost is unknown.
      </p>
    </details>
  )
}
