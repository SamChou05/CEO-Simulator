import { matchesTurn } from './turn-output.mjs'

// Plain final prose can answer a standalone question only while the original
// question remains the turn's sole input. This evidence is live-turn only.
// After recovery a new delivery must establish its own recipient.
export class QuestionTurns {
  #pending = new WeakMap()

  begin(run, messages, text) {
    const [question] = messages
    if (!run.task && messages.length === 1 && question.kind === 'question')
      this.#pending.set(run, { question, text })
  }

  steer(run) {
    // A steer can arrive before its RPC acknowledgement, even when that
    // acknowledgement is ultimately lost. Explicit replies still work.
    this.#pending.delete(run)
  }

  operatorRequest(run) {
    // A decision or permission response belongs to the specialist. Even
    // after the request closes, only an explicit reply may go to the asker.
    if (this.#pending.get(run)?.question.from) this.#pending.delete(run)
  }

  // An explicit answer may fail before it can be saved. Keep the question
  // for the unlinked-send guard, but never substitute final prose for it.
  explicitReply(run, replyTo) {
    const pending = this.#pending.get(run)
    if (pending?.question.from && pending.question.id === replyTo) pending.explicit = true
  }

  observeInput(worker, item, turnId) {
    const run = worker.run
    const pending = this.#pending.get(run)
    if (!pending) return
    // Older clients omit clientId. Accept the exact original text, and
    // count started/completed notifications for one input only once.
    const original =
      turnId === run.turn &&
      matchesTurn(worker, item) &&
      (item.clientId == null || item.clientId === run.key) &&
      item.content?.length === 1 &&
      item.content[0]?.type === 'text' &&
      item.content[0].text === pending.text
    if (!original || (pending.input && item.id !== pending.input)) this.#pending.delete(run)
    else pending.input = item.id
  }

  allows(run, message) {
    const pending = this.#pending.get(run)
    return (
      pending?.question === message &&
      !pending.explicit &&
      message.attempt === run.key &&
      (!message.missionQuestion || !!run.outputId)
    )
  }

  // A tool call can follow commentary, before we have a final answer.
  // Use the same sole-input evidence as the automatic prose reply.
  unanswered(run) {
    const q = this.#pending.get(run)?.question
    if (q?.state === 'received' && !q.dismissed && q.attempt === run.key) return q
  }
}
