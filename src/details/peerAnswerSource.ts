import { decisionText, matchesPeerTitle } from '../../server/question-title.mjs'
import { identifier, timestamp } from '../../server/attempt-evidence.mjs'
import { messageLinks } from '../messageExchange'
import { deliveryLabel } from '../messageDelivery'
import type { Issue, Note, Project, Worker } from '../types'
import { textAt, validRevision } from './decisionHistory'

function index<T>(rows: T[], key: (row: T) => string | undefined) {
  const byId = new Map<string, T | undefined>()
  if (!Array.isArray(rows)) return byId
  for (const row of rows) {
    const id = row && key(row)
    if (id) byId.set(id, byId.has(id) ? undefined : row)
  }
  return byId
}

// A withdrawn decision retains its last text. Every earlier revision must
// still be present, in order, including the original answer at v1.
function intactHistory(note: Note, version: number) {
  const history = note.history === undefined ? [] : note.history
  if (
    !validRevision(version) ||
    !timestamp(note.at) ||
    (note.updatedAt !== undefined && !timestamp(note.updatedAt)) ||
    (note.withdrawn !== undefined && typeof note.withdrawn !== 'boolean') ||
    typeof note.text !== 'string' ||
    !note.text.trim() ||
    !Array.isArray(history) ||
    history.length !== version - 1
  )
    return false
  for (const [index, row] of history.entries()) {
    if (row?.revision !== index + 1 || typeof row.text !== 'string' || !row.text.trim() || !timestamp(row.at))
      return false
  }
  return !note.withdrawn || history.at(-1)?.text === note.text
}

// Both directions use the same evidence. Only build the message and chat
// indexes if a peer decision is present, once per snapshot.
export function answerSources(p: Project) {
  const issues = index(p.issues, (i) => i.id)
  const workers = index(p.workers, (w) => w.id)
  let read: ReturnType<typeof prepare> | undefined
  return { issues, workers, peer: (i: Issue) => (read ??= prepare())(i) }

  function prepare() {
    const messages = index(p.messages, (m) => m.id)
    const replied = new Set(p.messages.map((m) => m.replyTo))
    const tasks = index(p.tasks, (t) => t.id)
    const escalations = index(p.issues, (i) =>
      'peerQuestion' in i && i.peerQuestion === true ? i.message : undefined,
    )
    const records = Array.isArray(p.notes) ? p.notes : []
    const notes = index(records, (n) => n.id)
    const byIssue = index(records, (n) => n.issue)
    // Group decisions also claim their source issues, even though an
    // escalated peer answer can only produce an individual decision.
    for (const n of records) {
      if (!Array.isArray(n?.sources)) continue
      for (const s of n.sources) if (s?.issue) byIssue.set(s.issue, undefined)
    }
    const byReply = index(p.issues, (i) => i.peerReply?.id)
    const byDecision = index(p.issues, (i) => i.peerReply?.decision ?? undefined)
    const chats = new Map<Worker, Map<string, Worker['chat'][number] | undefined>>()
    const link = messageLinks(p, new Set())

    // A peer decision has one immutable issue and local user chat source.
    // The current brief text may have been revised or withdrawn since then.
    function decision(i: Issue, asker: Worker) {
      const note = byIssue.get(i.id)
      if (
        !note ||
        !identifier(note.id) ||
        notes.get(note.id) !== note ||
        note.decision !== true ||
        note.worker !== asker.id ||
        note.sources !== undefined ||
        !identifier(note.source)
      )
        return
      let chat = chats.get(asker)
      if (!chat) {
        chat = index(asker.chat, (row) => row.id)
        chats.set(asker, chat)
      }
      const source = chat.get(note.source!)
      const version = note.revision === undefined ? 1 : note.revision
      // recordAnswer saves the escalation title (sometimes shortened) and answer
      // together. An edit or withdrawal moves this original text into history.
      const original = textAt(note, 1)
      if (
        source?.role !== 'user' ||
        source.text !== i.closed ||
        // Pre-upgrade decisions may have kept the original split character.
        (original !== decisionText(i.title, i.closed) && original !== i.title + ' ' + i.closed) ||
        !intactHistory(note, version)
      )
        return
      return { id: note.id, version, withdrawn: note.withdrawn }
    }

    // Historical exchanges may outlive a worker's name, archive or assignment.
    // Use the receipt's pair, never an escalation reason or the current task owner.
    function exchange(i: Issue) {
      if (
        !identifier(i.id) ||
        issues.get(i.id) !== i ||
        i.kind !== 'question' ||
        typeof i.closed !== 'string' ||
        !i.closed.trim() ||
        !i.message ||
        escalations.get(i.message) !== i
      )
        return
      const q = messages.get(i.message)
      if (
        !q ||
        !identifier(q.id) ||
        q.kind !== 'question' ||
        typeof q.text !== 'string' ||
        !q.text.trim() ||
        !matchesPeerTitle(i.title, q.text) ||
        q.replyTo ||
        q.from !== i.worker ||
        q.task !== i.task ||
        q.to === q.from ||
        !identifier(q.from) ||
        !identifier(q.to)
      )
        return
      const asker = workers.get(q.from!)
      const specialist = workers.get(q.to)
      if (!asker || !specialist) return
      const task = q.task ? tasks.get(q.task) : undefined
      if (q.task != null && (!identifier(q.task) || !task)) return
      const source = { q, asker, specialist, task, reply: undefined, status: undefined }
      if (q.dismissed && q.state !== 'acted') return source
      if (q.state !== 'acted' || q.result !== i.closed || q.dismissed) return
      const links = link(q)
      const reply = links?.reply
      if (!reply) {
        if (!replied.has(q.id)) return source
        return
      }
      if (
        !identifier(reply.id) ||
        reply.resume !== q.task ||
        reply.text !== i.closed ||
        (reply.createdByUser !== undefined &&
          q.actedByUser !== undefined &&
          reply.createdByUser !== q.actedByUser) ||
        !['sent', 'received', 'acted'].includes(reply.state)
      )
        return
      return {
        ...source,
        reply,
        status: links.paused ? 'Queue paused' : deliveryLabel(reply, links.replyHold),
      }
    }

    return (i: Issue) => {
      const proof = exchange(i)
      const reply = proof?.reply
      const user =
        proof?.q.state === 'acted' && proof.q.actedByUser === true && (!reply || reply.createdByUser === true)
      const note = user && proof ? decision(i, proof.asker) : undefined
      if (!Object.hasOwn(i, 'peerReply')) return { proof, user, note, outcome: undefined }

      // Absence of a note is not evidence of reply-only intent. Both new
      // outcomes require an exact, unique record of the developer's reply.
      const receipt = i.peerReply
      const unconfirmed = { proof, user, note: undefined, outcome: 'unconfirmed' as const }
      if (
        !user ||
        !reply ||
        !receipt ||
        typeof receipt !== 'object' ||
        Array.isArray(receipt) ||
        Object.keys(receipt).length !== 2 ||
        receipt.id !== reply.id ||
        byReply.get(reply.id) !== i ||
        !identifier(p.id) ||
        p.demo ||
        p.storageHold ||
        p.activityStale ||
        !Array.isArray(p.notes) ||
        proof.q.failed ||
        proof.q.withdrawnAt != null ||
        proof.q.resume ||
        reply.defer
      )
        return unconfirmed
      if (receipt.decision === null && !byIssue.has(i.id))
        return { proof, user, note: undefined, outcome: 'reply' as const }
      if (note && note.id === receipt.decision && byDecision.get(note.id) === i)
        return { proof, user, note, outcome: 'shared' as const }
      return unconfirmed
    }
  }
}
