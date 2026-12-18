import { useMemo } from 'react'
import { ChevronRight, GitPullRequest } from 'lucide-react'
import { ruleAccountsMatch } from '../../server/completion-address.mjs'
import { agentTag, type DisplayWorker } from '../agentLabel'
import { readPlan } from '../missions/plan'
import { useMissionDraft } from '../missions/useMissionDraft'
import { pairDraftKey, pairPlan, type PairPlan } from '../pairPlan'
import { unique, uniqueById } from '../records'
import type { Project } from '../types'
import type { Link } from './connections'

// A reply can reverse the featured arrow without reversing the team's
// workflow. Only use an unambiguous active rule outside mission filters.
export function suggestedPair(p: Project, first: Link, scoped: boolean) {
  if (!scoped && (first.kind === 'message' || first.kind === 'handoff')) {
    const a = unique(p.workers, first.a)
    const b = unique(p.workers, first.b)
    if (!a || !b) return
    const [rule, other] = uniqueById(p.completionRules ?? []).filter((rule) => {
      if (rule.paused) return false
      if (rule.from === a.id && rule.to === b.id) return ruleAccountsMatch(rule, a, b)
      if (rule.from === b.id && rule.to === a.id) return ruleAccountsMatch(rule, b, a)
      return false
    })
    if (rule && !other) return pairPlan(p, rule.from, rule.to)
  }
  return pairPlan(p, first.a, first.b)
}

function agentName(worker: DisplayWorker) {
  const tag = worker[agentTag]
  return (
    <>
      <bdi>{tag?.name ?? worker.name}</bdi>
      {tag && <bdi dir="ltr">{tag.tag}</bdi>}
    </>
  )
}

type Props = { p: Project; pair: PairPlan; open: () => void }
export function MapBuildReview({ p, pair, open }: Props) {
  // Share the planner's revision-aware read, including temporary drafts.
  // A custom workflow may no longer assign these two roles to this pair.
  const { text } = useMissionDraft(pairDraftKey(pair))
  const saved = useMemo(() => readPlan(text, !p.demo), [text, p.demo])
  const steps = saved?.steps
  const ordered = steps?.length === 2 && steps[1].deps.includes(steps[0].id)
  const owner = (id: string) => (id === pair.from || id === pair.to) && unique(p.workers, id)
  const first = text ? ordered && owner(steps[0].worker) : owner(pair.from)
  const second = text ? ordered && owner(steps[1].worker) : owner(pair.to)
  const description =
    first && second && first !== second
      ? text
        ? 'Saved draft. ' + first.name + ' → ' + second.name
        : first.name + ' builds. ' + second.name + ' reviews.'
      : 'Open saved draft'
  return (
    <button
      className="mi-build-review"
      type="button"
      aria-label="Build and review"
      aria-description={description}
      title={description}
      onClick={open}
    >
      <GitPullRequest size={15} aria-hidden />
      <span className="mi-plan-copy">
        Build and review
        <small>
          {first && second && first !== second ? (
            <>
              <span>
                {text && 'Draft · '}
                {agentName(first)}
                {!text && ' builds'}
              </span>
              <span>
                {text ? '→ ' : '· '}
                {agentName(second)}
                {!text && ' reviews'}
              </span>
            </>
          ) : (
            description
          )}
        </small>
      </span>
      <ChevronRight size={14} aria-hidden />
    </button>
  )
}
