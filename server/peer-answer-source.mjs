import { decisionText, matchesPeerTitle } from './question-title.mjs'
import { identifier, timestamp } from './attempt-evidence.mjs'
import { messagePairs } from './message-pairs.mjs'

/** @typedef {import('../src/types').Project} Project */
/** @typedef {import('../src/types').Worker} Worker */
/** @typedef {import('../src/types').Issue} Issue */
/** @typedef {import('../src/types').Message} Message */

/**
 * @template T
 * @param {T[]} rows
 * @param {(row:T)=>string | undefined} key
 * @returns {Map<string,T | undefined>}
 */
function index(rows, key) {
  const byId = new Map()
  if (!Array.isArray(rows)) return byId
  for (const row of rows) {
    const id = row && key(row)
    if (id) byId.set(id, byId.has(id) ? undefined : row)
  }
  return byId
}

// A withdrawn decision retains its last text. Every earlier revision must
// still be present, in order, including the original answer at v1.
function intactHistory(note, version) {
  const history = note.history === undefined ? [] : note.history
  if (
    !Number.isSafeInteger(version) ||
    version < 1 ||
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
/** @param {Project} p */
export function answerSources(p) {
  const issues = index(p.issues, (i) => i.id)
  const workers = index(p.workers, (w) => w.id)
  /** @type {ReturnType<typeof prepare> | undefined} */
  let read
  return {
    issues,
    workers,
    /** @param {Issue} i */
    peer: (i) => (read ??= prepare()).peer(i),
    /** @param {Message} reply */
    changed: (reply) => (read ??= prepare()).changed(reply),
  }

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
    /** @type {Map<Worker, Map<string, Worker['chat'][number] | undefined>>} */
    const chats = new Map()
    const link = messagePairs(p)

    // A peer decision has one immutable issue and local user chat source.
    // The current brief text may have been revised or withdrawn since then.
    function decision(i, asker) {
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
      const source = chat.get(note.source)
      const version = note.revision === undefined ? 1 : note.revision
      // recordAnswer saves the escalation title (sometimes shortened) and answer
      // together. An edit or withdrawal moves this original text into history.
      if (!intactHistory(note, version)) return
      const original = version === 1 ? note.text : note.history[0].text
      if (
        source?.role !== 'user' ||
        source.text !== i.closed ||
        // Pre-upgrade decisions may have kept the original split character.
        (original !== decisionText(i.title, i.closed) && original !== i.title + ' ' + i.closed)
      )
        return
      return { id: note.id, version, withdrawn: note.withdrawn }
    }

    // Historical exchanges may outlive a worker's name, archive or assignment.
    // Use the receipt's pair, never an escalation reason or the current task owner.
    function exchange(i) {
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
      const asker = workers.get(q.from)
      const specialist = workers.get(q.to)
      if (!asker || !specialist) return
      const task = q.task ? tasks.get(q.task) : undefined
      if (q.task != null && (!identifier(q.task) || !task)) return
      const source = { q, asker, specialist, task, reply: undefined }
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
      return { ...source, reply }
    }

    function eligible(question, reply) {
      return (
        identifier(p.id) &&
        !p.demo &&
        !p.storageHold &&
        !p.activityStale &&
        Array.isArray(p.notes) &&
        !question.failed &&
        !question.defer &&
        question.withdrawnAt == null &&
        !question.resume &&
        !reply.defer
      )
    }

    /** @param {Issue} i */
    function peer(i) {
      const proof = exchange(i)
      const reply = proof?.reply
      const user =
        proof?.q.state === 'acted' && proof.q.actedByUser === true && (!reply || reply.createdByUser === true)
      const note = user && proof ? decision(i, proof.asker) : undefined
      if (!Object.hasOwn(i, 'peerReply')) return { proof, user, note, outcome: undefined }

      // Absence of a note is not evidence of reply-only intent. Both new
      // outcomes require an exact, unique record of the developer's reply.
      const receipt = i.peerReply
      const unconfirmed = { proof, user, note: undefined, outcome: 'unconfirmed' }
      if (
        !user ||
        !reply ||
        !receipt ||
        typeof receipt !== 'object' ||
        Array.isArray(receipt) ||
        Object.keys(receipt).length !== 2 ||
        receipt.id !== reply.id ||
        byReply.get(reply.id) !== i ||
        !eligible(proof.q, reply)
      )
        return unconfirmed
      if (receipt.decision === null && !byIssue.has(i.id))
        return { proof, user, note: undefined, outcome: 'reply' }
      if (note && note.id === receipt.decision && byDecision.get(note.id) === i)
        return { proof, user, note, outcome: 'shared' }
      return unconfirmed
    }

    // Only a fully linked developer answer can go stale as project guidance.
    // Older workspaces may have a verified source but no explicit outcome.
    // Never promote a missing outcome to a reply-only or shared receipt.
    /** @param {Message} reply */
    function changed(reply) {
      if (
        reply?.createdByUser !== true ||
        !reply.replyTo ||
        reply.failed ||
        reply.dismissed ||
        reply.withdrawnAt != null ||
        reply.kind !== 'message'
      )
        return
      const issue = escalations.get(reply.replyTo)
      if (!issue) return
      const { proof, note } = peer(issue)
      if (!note || note.version <= 1 || proof?.reply !== reply) return
      if (
        !Object.hasOwn(issue, 'peerReply') &&
        (byReply.has(reply.id) || byDecision.has(note.id) || !eligible(proof.q, reply))
      )
        return
      return note
    }
    return { peer, changed }
  }
}
