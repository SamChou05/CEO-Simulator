import { correctionPreference } from './routine-patterns.mjs'

// These hooks run after a successful save. Keep the original receipt valid
// even if the optional memory store is temporarily unavailable.
function observe(fn) {
  return (...args) => {
    try {
      fn(...args)
    } catch {
      console.warn('Could not update local memory. The workspace change was saved.')
    }
  }
}

export function memoryCapture(db, memory) {
  const contributing = (space) => memory.request({ space, action: 'status' }).contribute
  const inspect = (space) => memory.request({ space, action: 'inspect' }).items
  const desk = observe((space, previous, request) => {
    if (!contributing(space)) return
    // Replaying a pre-consent receipt is not a new completion. Read only
    // identifiers of new saves, including a generated app's approved write.
    const row = db
      .prepare(
        `
      SELECT id, revision FROM desk_items JOIN desk_receipts USING(sequence)
      WHERE space=? AND sequence>? AND request=? AND json_extract(data, '$.archived')=0
    `,
      )
      .get(space, previous, request)
    if (!row) return
    const action = space === 'operations' ? 'plan' : row.revision === 1 ? 'draft' : 'revise'
    memory.completed(space, { space, kind: 'record', ...row }, [action, 'save'])
  })
  const routine = observe((space, entry) => {
    if (!contributing(space)) return
    // The routine's learning opt-in is independent. Only a complete entry
    // observed at save time can contribute. Do not read its inputs or output.
    const observed = db
      .prepare(
        `
      SELECT 1 FROM desk_routine_observations JOIN desk_routine_learning USING(space)
      WHERE space=? AND id=? AND enabled=1
    `,
      )
      .get(space, entry.id)
    if (!observed) return
    const source = { space, kind: 'routine', id: entry.id, revision: entry.revision ?? 1 }
    memory.completed(space, source, ['collect', 'draft', 'save'])
  })

  const forget = observe((space, id) => {
    // Forgetting remains available while contribution is paused. Removing
    // the original evidence also retires derived procedures and shares.
    for (const item of inspect(space)) {
      const source = item.sources[0]
      if (item.kind === 'event' && source?.kind === 'routine' && (id === '*' || source.id === id))
        memory.request({ space, action: 'forget', id: item.id, expected: item.revision })
    }
  })
  const automation = observe(({ space, action, id, correction, expected }, learning) => {
    if (action === 'forget') return forget(space, id)
    if (action !== 'correct' || !learning.enabled) return
    // Reuse the automation's strict formatting vocabulary. Never copy
    // user text, client names or an example's title into automatic memory.
    const matches = inspect(space).filter((item) =>
      item.sources.some((source) => source.kind === 'routine' && source.id === id),
    )
    const event = matches.find((item) => item.kind === 'event')
    if (!event) return
    const prior = matches.find((item) => item.kind === 'preference')
    const text = contributing(space) && correctionPreference(correction)
    if (prior) {
      // Keep independent edits made through Memory. Superseding a derived
      // preference also revokes a personal copy of the old guidance.
      if (prior.text !== correctionPreference(expected) || prior.text === text) return
      const target = { space, id: prior.id, expected: prior.revision }
      if (text) memory.request({ ...target, action: 'edit', text })
      else memory.request({ ...target, action: 'forget' })
    } else if (text) memory.remember(space, { kind: 'preference', text, sources: event.sources })
  })
  return { desk, routine, forget, automation }
}
