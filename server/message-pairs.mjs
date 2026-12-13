function index(rows, key) {
  const byId = new Map()
  for (const row of rows) {
    const id = key(row)
    if (typeof id === 'string' && id.trim()) byId.set(id, byId.has(id) ? undefined : row)
  }
  return byId
}

// The question is acted on when the answer is authored. The answer has
// its own delivery, receipt and action. Never infer a pair by text, names
// or time, or use a recipient's unrelated active task as the request.
/** @typedef {import('../src/types').Task} Task */
/** @typedef {import('../src/types').Message} Message */
/**
 * @param {import('../src/types').Project} p
 * @returns {(m:Message)=>{origin?:Task, question?:Message, reply?:Message, request?:Task}|undefined}
 */
export function messagePairs(p) {
  const messages = index(p.messages, (m) => m.id)
  const replies = index(p.messages, (m) => m.replyTo)
  const tasks = index(p.tasks, (t) => t.id)
  const workers = index(p.workers, (w) => w.id)
  return (m) => {
    if (messages.get(m.id) !== m) return
    const origin = m.task ? tasks.get(m.task) : undefined
    const question = m.replyTo ? messages.get(m.replyTo) : m
    const reply = question && replies.get(question.id)
    if (
      !question?.from ||
      question.replyTo ||
      question.kind !== 'question' ||
      question.state !== 'acted' ||
      question.dismissed ||
      !reply ||
      messages.get(reply.id) !== reply ||
      !['message', 'handoff'].includes(reply.kind) ||
      !workers.get(question.from) ||
      !workers.get(question.to) ||
      question.from === question.to ||
      reply.from !== question.to ||
      reply.to !== question.from ||
      (question.result !== undefined && question.result !== reply.text) ||
      (reply.resume !== undefined && reply.resume !== question.task)
    )
      return { origin }
    return { origin, question, reply, request: question.task ? tasks.get(question.task) : undefined }
  }
}
