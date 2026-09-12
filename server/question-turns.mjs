// Plain final prose can answer a standalone question only while the original
// question remains the turn's sole input. This evidence is live-turn only.
// After recovery a new delivery must establish its own recipient.
export class QuestionTurns {
  #pending = new WeakMap()

  begin(run, messages, text) {
    const [question] = messages
    if (!run.task && messages.length === 1 && question.kind === 'question')
      this.#pending.set(run, { question, text, final: !question.missionQuestion })
  }

  steer(run) {
    // A steer can arrive before its RPC acknowledgement, even when that
    // acknowledgement is ultimately lost. Explicit replies still work.
    this.#pending.delete(run)
  }

  observe(run, item, completed) {
    const pending = this.#pending.get(run)
    if (!pending) return
    if (item.type === 'agentMessage') {
      // A malformed final item must not promote earlier commentary left in run.output.
      pending.final =
        completed && typeof item.text === 'string' && (item.phase == null || item.phase === 'final_answer')
    } else if (item.type === 'userMessage') {
      // Older clients omit clientId. Accept the exact original text, and
      // count started/completed notifications for one input only once.
      const original =
        item.clientId != null
          ? item.clientId === run.key
          : item.content?.length === 1 &&
            item.content[0].type === 'text' &&
            item.content[0].text === pending.text
      if (!original || (pending.input && item.id !== pending.input)) this.#pending.delete(run)
      else pending.input = item.id
    }
  }

  allows(run, message) {
    const pending = this.#pending.get(run)
    return pending?.final && pending.question === message && message.attempt === run.key
  }

  // A tool call can follow commentary, before we have a final answer.
  // Use the same sole-input evidence as the automatic prose reply.
  unanswered(run) {
    const q = this.#pending.get(run)?.question
    if (q?.state === 'received' && !q.dismissed && q.attempt === run.key) return q
  }
}
