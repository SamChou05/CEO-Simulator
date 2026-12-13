// Legacy human messages omitted both fields. A lost peer reference must
// never make the app or an agent attribute that message to the developer.
/** @param {{from?: string | null, createdByUser?: boolean}} message */
export function humanMessage({ from, createdByUser }) {
  return from == null && (createdByUser === true || createdByUser === undefined)
}

// Shared by the composer and coordinator. A question can hold the sender's
// queue. Only attach it to an assignment the developer actually reviewed.
/** @typedef {{project:string,worker:string,task:string|null,run:string|null,turn:string|null}} QuestionSource */

/**
 * @param {import('../src/types').Project} p
 * @param {string} from
 * @returns {QuestionSource}
 */
export function questionSource(p, from) {
  const run = p.workers.find((w) => w.id === from)?.run
  // Reviews and overlap issues can block a task after its turn has ended.
  // A turn retains its task during the asynchronous final checkout read.
  const task = p.demo
    ? p.tasks.find((t) => t.worker === from && t.status === 'working')?.id
    : run?.turn && !run.planning && !run.stop
      ? run.task
      : undefined
  return {
    project: p.id,
    worker: from,
    task: task ?? null,
    run: run?.key ?? null,
    turn: run?.turn ?? null,
  }
}

/** @param {QuestionSource | undefined | null} expected @param {QuestionSource} current */
export function sameQuestionSource(expected, current) {
  return (
    !!expected &&
    expected.project === current.project &&
    expected.worker === current.worker &&
    expected.task === current.task &&
    expected.run === current.run &&
    expected.turn === current.turn
  )
}

/** @param {import('../src/types').Project} p @param {import('../src/types').Message} m */
export function unsentQuestion(p, m) {
  if (!m.task || m.kind !== 'question' || m.state !== 'sent' || m.dismissed || m.failed) return false
  if (!m.attempt) return true
  // A dedicated delivery reserves the question before binding. Only that
  // reservation is recallable, never a submitted turn or an in-flight steer.
  const run = p.workers.find((w) => w.id === m.to)?.run
  return run?.reservingQuestion && run.delivery === m.id && run.key === m.attempt
}
