import { buildStage, reviewStage } from '../../server/first-roles.mjs'
import { pairPlan, type PairPlan } from '../pairPlan'
import type { Panel, Project } from '../types'
import { blankStep, type Plan, type Step } from './plan'

function reviewStep(p: Project, pair: PairPlan, producer: Step): Step {
  return {
    ...blankStep(p, pair.to),
    ...reviewStage,
    deps: [producer.id],
    codeDeps: pair.separate ? [producer.id] : [],
  }
}

export function buildReview(p: Project, pair: PairPlan, first?: Panel['firstDraft']): Plan {
  const build = blankStep(p, pair.from)
  const [goal, ...lines] = (first?.title.trim() ?? '').split(/\r?\n/)
  return {
    missionId: crypto.randomUUID(),
    goal,
    steps: [
      {
        ...build,
        title: buildStage.title,
        context: lines.join('\n'),
        review: first?.review ?? build.review,
        expected: first?.expected.trim() || buildStage.expected,
      },
      reviewStep(p, pair, build),
    ],
  }
}

export type ReviewSetup = { builder: string; reviewer: string; rounds: 1 | 2 }

// Only the builder produces code. Each revision consumes the reviewer's
// findings as a result, even when there are no issues to fix.
export function reviewPlan(
  p: Project,
  plan: Plan,
  { builder, reviewer, rounds }: ReviewSetup,
): Plan | undefined {
  const pair = pairPlan(p, builder, reviewer)?.pairPlan
  if (!pair || (rounds !== 1 && rounds !== 2) || plan.decisionRefs?.length) return

  // Never promote a dependent stage to an unconditional build.
  const first = plan.steps[0].deps.length ? blankStep(p, builder) : plan.steps[0]
  const build = {
    ...first,
    worker: builder,
    title: first.title.trim() ? first.title : buildStage.title,
    expected: first.expected.trim() ? first.expected : buildStage.expected,
  }
  const steps = [build]
  let producer = build
  for (let round = 1; round <= rounds; round++) {
    const suffix = rounds === 1 ? '' : ' ' + round
    const review = { ...reviewStep(p, pair, producer), title: 'Independent review' + suffix }
    producer = {
      ...blankStep(p, builder),
      title: 'Revise from findings' + suffix,
      context:
        'Use the independent review to fix confirmed issues within scope. If no changes are needed, leave the files unchanged and explain why.',
      expected:
        'Summarize each finding, how you addressed it or why it remains open, and the checks you ran. Include evidence for the next reviewer.',
      files: build.files,
      deps: [review.id],
    }
    steps.push(review, producer)
  }
  steps.push({
    ...reviewStep(p, pair, producer),
    title: 'Final review',
    context:
      'Verify the response to each finding against the current implementation, tests and mission goal. Do not edit files. Report any remaining issues for the developer.',
  })
  // The regular draft update rotates the run ID and carries unchanged pins.
  const source = plan.source?.stepId === build.id ? plan.source : undefined
  return { ...plan, steps, source }
}
