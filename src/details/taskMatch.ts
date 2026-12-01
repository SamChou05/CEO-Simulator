import { attemptReceipts } from '../deferredAttachments'
import type { Project, Worker } from '../types'
import { matchExcerpt } from '../WorkerGoalMatch'

// Match whole words. A common action can describe a role, but two unrelated
// assignments that start with "Review" don't establish shared experience.
const filler = new Set(
  `an and are as at be by can do for from in into is it new of on or our please that the this to with
  you your add change changes current make task update write`.split(/\s+/),
)
const actions = new Set(['build', 'check', 'create', 'fix', 'implement', 'plan', 'review', 'test'])
function words(text: string) {
  const terms = new Map<string, string>()
  for (const token of text.toLowerCase().match(/[\p{L}\p{M}\p{N}]+/gu) ?? []) {
    if (token.length < 2 || filler.has(token) || /^\d+$/.test(token)) continue
    const key = token
      .normalize()
      .replace(/^(review|test)(er|ing|s)$/, '$1')
      .replace(/^([a-z]{2,}[a-rt-z])s$/, '$1')
    terms.set(key, token)
  }
  return terms
}

type Evidence = { title: string; terms: Map<string, string>; at: number }

// Index once per snapshot. A reassignment can leave another agent's attempts
// behind. Only the final, attributable completion supports this task title.
export function workHistory(p: Project) {
  const history = new Map<string, Evidence[]>()
  const receipts = attemptReceipts(p)
  for (const task of p.tasks) {
    if (task.status !== 'completed' || task.planOnly) continue
    const last = task.attempts?.at(-1)
    const owner = receipts.worker(task.worker)
    if (
      !owner ||
      owner.archived ||
      last?.status !== 'completed' ||
      last.worker !== owner.id ||
      (last.provider ?? 'codex') !== (owner.provider ?? 'codex') ||
      receipts.confirmed(last.id)?.attempt !== last
    )
      continue
    const rows = history.get(owner.id) ?? []
    rows.push({ title: task.title, terms: words(task.title), at: last.endedAt ?? task.at })
    history.set(owner.id, rows)
  }
  return history
}

function overlap(terms: Map<string, string>, query: Set<string>) {
  let count = 0,
    focus = ''
  for (const [key, token] of terms) {
    if (!query.has(key)) continue
    count++
    if (token.length > focus.length) focus = token
  }
  return { count, focus }
}

export function taskMatch(title: string, history: ReturnType<typeof workHistory>) {
  const query = new Set(words(title).keys())
  const topic = new Set([...query].filter((word) => !actions.has(word)))
  return (worker: Worker) => {
    const role = overlap(words(worker.role || ''), query)
    const goal = worker.goal?.text ?? ''
    const saved = overlap(words(goal), topic)
    let prior
    for (const row of history.get(worker.id) ?? []) {
      const hit = overlap(row.terms, topic)
      if (!hit.count) continue
      if (!prior || hit.count > prior.count || (hit.count === prior.count && row.at > prior.at))
        prior = { ...row, ...hit }
    }
    // Use the single most relevant task so volume alone never wins.
    const score = role.count * 3 + (prior?.count ?? 0) * 2 + saved.count
    if (!score) return
    const excerpt = prior
      ? matchExcerpt(prior.title, prior.focus, 'Completed')
      : saved.count
        ? matchExcerpt(goal, saved.focus, 'Goal')
        : undefined
    return { score, excerpt }
  }
}
