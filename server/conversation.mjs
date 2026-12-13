import { identifier } from './attempt-evidence.mjs'
import { check } from './validation.mjs'
import { id } from './store.mjs'
import { finalText, visibleItem } from './turn-output.mjs'

export const batchIntro =
  'Relay peer replies for one assignment. Use all replies together. Acknowledge each reply ID separately after acting.'

export function addChat(w, role, text, key = id(), at = Date.now()) {
  const existing = w.chat.find((c) => c.id === key)
  if (existing) existing.text = text
  else w.chat.push({ role, text, id: key, at })
  return key
}

const finalPhase = (phase) => phase == null || phase === 'final_answer'

// Notes also carry role=agent. Only a completed answer can be cited. Deltas
// replace any prior eligibility until Codex confirms the complete reply.
export function addReply(w, key, text, { delta, planning, phase } = {}) {
  let row = w.chat.find((c) => c.id === key)
  if (!row) {
    row = { id: key, role: 'agent', text: '', at: Date.now() }
    w.chat.push(row)
  }
  row.text = delta ? row.text + text : text
  if (planning) row.planningReply = true
  if (!delta && !row.planningReply && finalPhase(phase)) row.completedReply = true
  else delete row.completedReply
}

const ambiguous = 'A chat message ID is missing, invalid or conflicting. Saved history is unchanged.'

function claim(ids, key) {
  check(identifier(key) && !ids.has(key), ambiguous)
  ids.add(key)
  return key
}

export function conversation(turns, batches) {
  const ids = new Set()
  const messages = []
  for (const turn of turns) {
    const at = (turn.startedAt || 0) * 1000
    for (const it of turn.items) {
      if (it.type === 'userMessage') {
        const text = it.content
          .filter((c) => c.type === 'text')
          .map((c) => c.text)
          .join('\n')
        // A client ID links the local bubble. A distinct native ID still
        // belongs to this input and cannot also identify a citable reply.
        const key = claim(ids, it.clientId ?? it.id)
        if (it.id != null && it.id !== key) claim(ids, it.id)
        const batch = batches?.get(turn.id)
        if (batch && (it.clientId === batch || (!it.clientId && text.startsWith(batchIntro)))) {
          batches.delete(turn.id)
          continue
        }
        messages.push({ id: key, role: 'user', text: text || 'Attachment', at })
      }
      if (it.type === 'agentMessage' && visibleItem(it)) {
        const completed = (!turn.status || turn.status === 'completed') && finalText(it)
        messages.push({
          id: claim(ids, it.id),
          role: 'agent',
          text: it.text,
          at,
          ...(completed && { completedReply: true }),
        })
      }
    }
  }
  return messages
}

// Codex sees a single input. Keep individual peer receipts without appending
// the same answers again as a developer-authored message.
export function receiptBatches(p, w) {
  const peers = new Set(w.chat.filter((c) => c.role === 'peer').map((c) => c.id))
  const batches = new Map()
  for (const t of p.tasks)
    for (const a of t.attempts || [])
      if (a.worker === w.id && a.turn && a.deliveries?.every((id) => peers.has(id))) batches.set(a.turn, a.id)
  return batches
}

export function reconcileChat(p, w, messages) {
  const previous = new Map()
  for (const row of w.chat) {
    // Local receipt keys can be caller-provided strings, including spaces.
    // They must be unique here but need not be valid provider item IDs.
    check(typeof row?.id === 'string' && row.id.trim() && !previous.has(row.id), ambiguous)
    previous.set(row.id, row)
  }
  const known = new Set()
  for (const row of messages) claim(known, row.id)
  const manual = w.chat.filter((c) => !known.has(c.id))
  const plans = new Set(
    p.tasks.flatMap((t) =>
      t.proposal?.message && (t.proposal.worker ?? t.worker) === w.id ? [t.proposal.message] : [],
    ),
  )
  const merged = messages.map((c) => {
    const local = previous.get(c.id)
    // Codex represents peer deliveries as user inputs. Never promote a
    // local user or peer row to a provider reply (or the reverse).
    check(
      !local ||
        local.role === c.role ||
        (local.role === 'peer' && c.role === 'user' && local.text === c.text),
      ambiguous,
    )
    if (c.role === 'agent') {
      // Provider item IDs, never similar text, identify a reply. Keep its
      // original time, but a refreshed body invalidates previous citations.
      if (local?.planningReply || plans.has(c.id)) {
        c.planningReply = true
        delete c.completedReply
      }
      return local ? { ...c, at: local.at } : c
    }
    if (local) return local
    const n = manual.findIndex((x) => x.text === c.text && (x.role === 'user' || x.role === 'peer'))
    return n < 0 ? c : manual.splice(n, 1)[0]
  })
  // Grouped decisions and brief sources can be local-only records.
  const sources = new Set()
  for (const note of p.notes) {
    if (note.source && (!note.worker || note.worker === w.id)) sources.add(note.source)
    for (const s of note.sources || []) if (s.worker === w.id) sources.add(s.source)
  }
  for (const c of manual) {
    if (c.role === 'peer') merged.push(c)
    else if (sources.has(c.id)) {
      const { completedReply, ...historical } = c
      merged.push(historical)
    }
  }
  return merged.sort((a, b) => a.at - b.at)
}
