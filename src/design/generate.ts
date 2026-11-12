import { validDesign } from '../../server/design-spec.mjs'
import { ComponentCheckError } from './componentData'
import type { Design, useDesign } from './WorkspaceDesign'

export type GenerationPhase = 'generating' | 'checking' | 'reviewing' | 'repairing'
export type Failure = { design: Design; reason: string; image?: string }
type Options = {
  context: NonNullable<ReturnType<typeof useDesign>>
  request: string
  signal: AbortSignal
  phase: (p: GenerationPhase) => void
  reject: (e: Failure) => void
  auto: boolean
  edited?: Design
  repair?: Failure
}

async function post(body: object, signal: AbortSignal) {
  signal.throwIfAborted()
  const response = await fetch('/api/workspace-design', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    signal,
    body: JSON.stringify(body),
  })
  const reply = await response.json()
  signal.throwIfAborted()
  if (response.status === 422 && reply.repairable === true) throw new ComponentCheckError(reply.error)
  if (!response.ok) throw new Error(reply.error || 'Could not generate a design.')
  return reply
}

export async function generateDesign({
  context,
  request,
  signal,
  phase,
  reject,
  auto,
  edited,
  repair,
}: Options) {
  // Manual code edits are always checked locally and never uploaded implicitly.
  const visual = await import('./visual')
  signal.throwIfAborted()
  const layout = edited ? undefined : visual.captureWorkspace()
  let failure = repair
  let turns = 0
  let invalidOutput = ''
  for (;;) {
    let next = edited
    const goal = failure
      ? (
          'Fix this implementation while preserving the intended behavior. Local check: ' +
          failure.reason +
          ' Original request: ' +
          request
        ).slice(0, 2400)
      : request
    const prompt = invalidOutput
      ? ('Retry the request with a valid compact design. ' + invalidOutput + ' ' + goal).slice(0, 2400)
      : goal
    if (!next) {
      phase(failure || invalidOutput ? 'repairing' : 'generating')
      turns++
      try {
        const response = await post(
          { request: prompt, previous: failure?.design ?? context.design, layout, candidate: failure?.image },
          signal,
        )
        if (!validDesign(response.design)) throw new Error('Invalid interface design.')
        next = response.design as Design
        invalidOutput = ''
      } catch (error) {
        signal.throwIfAborted()
        if (!(error instanceof ComponentCheckError) || !auto || turns >= 3) throw error
        invalidOutput = error.message
        continue
      }
    }
    phase('checking')
    const candidate = next
    const components = candidate.components ?? []
    let reviewed = false
    const review = async () => {
      if (edited || !auto || !components.length || turns >= 3) return
      phase('reviewing')
      const main =
        components.find((c) => !context.design?.components?.some((p) => p.source === c.source)) ??
        components[0]
      const image = await visual.captureCandidate(main.source, main.location, signal)
      turns++
      const { review } = await post(
        {
          request: request.trim() || prompt,
          review: true,
          rulesChanged: JSON.stringify(candidate.rules) !== JSON.stringify(context.design?.rules ?? []),
          previous: candidate,
          layout,
          candidate: image,
        },
        signal,
      )
      if (!review || typeof review.approved !== 'boolean')
        throw new Error('The design review was incomplete.')
      if (!review.approved) throw new ComponentCheckError('Design review: ' + review.feedback)
      reviewed = true
    }
    try {
      await context.propose(candidate, context.project, signal, review)
      return { turns, reviewed }
    } catch (error) {
      signal.throwIfAborted()
      if (!(error instanceof ComponentCheckError)) throw error
      failure = {
        design: candidate,
        reason: error.message,
        image: error instanceof visual.VisualCheckError ? error.image : undefined,
      }
      if (edited || !auto || turns >= 3) {
        reject(failure)
        throw error
      }
    }
  }
}
