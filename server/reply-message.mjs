import { replyAddress } from './reply-address.mjs'
import { verifyReply } from './reply-evidence.mjs'
import { uniqueWorker } from './worker-location.mjs'
import { workerAccount } from './worker-profiles.mjs'
import { check } from './validation.mjs'

const changed = 'The reply or agents changed. Reopen the chat and review the excerpt again.'

// Keep the review proof on the request only. Ordinary message storage and
// delivery receive the reviewed text, with the developer as the actor.
export function checkReplyMessage(c, p, a) {
  const expected = a.expectedReply
  check(
    a.kind === 'message' &&
      a.exactAddress === true &&
      a.from !== a.to &&
      !a.files &&
      !a.remaining &&
      !a.replyTo &&
      !a.task &&
      (a.defer === undefined || typeof a.defer === 'boolean') &&
      typeof a.text === 'string' &&
      a.text.trim() === a.text &&
      a.text.isWellFormed() &&
      Number.isSafeInteger(expected?.at) &&
      expected.source?.worker === a.from &&
      c.projects.filter((row) => row.id === p.id).length === 1 &&
      !c.runtimeWrites.hold(p),
    changed,
  )
  const sender = uniqueWorker(p, a.from)
  const recipient = uniqueWorker(p, a.to)
  for (const [worker, pin] of [
    [sender, expected.sender],
    [recipient, expected.recipient],
  ]) {
    check(pin && pin === replyAddress(p, worker) && !c.archiving.has(worker), changed)
    if (!p.demo) workerAccount(c, worker)
  }
  const source = expected.source
  verifyReply(p, { kind: 'reply', source, text: a.text, edited: false })
  check(sender.chat.find((row) => row.id === source.item)?.at === expected.at, changed)
}
