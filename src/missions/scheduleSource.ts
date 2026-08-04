import { digest } from '../digest'
import { validWorkflow, type Step, type Template } from './plan'

export type ScheduleSourceRef = { templateId: string; fingerprint: string }
export type ScheduleSource =
  | { status: 'ready'; template: Template; ref: ScheduleSourceRef }
  | { status: 'missing' | 'changed' | 'invalid' | 'duplicate' | 'unavailable' }

const templateUUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/
const sha256 = /^[0-9a-f]{64}$/

// Field order is part of the v1 fingerprint. Project onto the same allowlist
// before instantiation, which otherwise spreads extra step fields into a draft.
function stage({ id, title, worker, context, expected, files, review, deps, codeDeps }: Step): Step {
  return { id, title, worker, context, expected, files, review, deps, codeDeps }
}

/**
 * Resolve one snapshot of the browser's template list. Omit the fingerprint
 * only for explicit linking. Only the reference may be sent to the host.
 */
export async function resolveScheduleSource(
  project: string,
  raw: string,
  templateId: string,
  expectedFingerprint?: string,
): Promise<ScheduleSource> {
  if (
    typeof project !== 'string' ||
    !project.trim() ||
    typeof templateId !== 'string' ||
    !templateUUID.test(templateId) ||
    typeof raw !== 'string' ||
    (expectedFingerprint !== undefined &&
      (typeof expectedFingerprint !== 'string' || !sha256.test(expectedFingerprint)))
  )
    return { status: 'invalid' }

  let rows: unknown
  try {
    rows = JSON.parse(raw || '[]')
  } catch {
    return { status: 'invalid' }
  }
  if (!Array.isArray(rows)) return { status: 'invalid' }
  // readTemplates discards invalid rows. A damaged duplicate must still
  // prevent us from choosing the other copy for a scheduled review.
  const matches = rows.filter((row) => row?.id === templateId)
  if (!matches.length) return { status: 'missing' }
  if (matches.length !== 1) return { status: 'duplicate' }
  const row = matches[0]
  if (typeof row.name !== 'string' || !row.name.trim() || !validWorkflow(row)) return { status: 'invalid' }

  const template: Template = { id: templateId, name: row.name, goal: row.goal, steps: row.steps.map(stage) }
  try {
    const fingerprint = await digest(JSON.stringify(['relay:schedule-source:v1', project, template]))
    if (!sha256.test(fingerprint)) return { status: 'unavailable' }
    if (expectedFingerprint !== undefined && fingerprint !== expectedFingerprint) return { status: 'changed' }
    return { status: 'ready', template, ref: { templateId, fingerprint } }
  } catch {
    return { status: 'unavailable' }
  }
}
