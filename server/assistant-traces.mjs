import { startTrace } from './traces.mjs'

// A request rejected by the assistant's scope checks never becomes an AI
// run. Start only at dispatch and finish after response validation.
export async function tracedAssistant(db, operation, ask, body, signal, space, project) {
  let trace
  if (
    space &&
    ((body?.memory && body.memory.space !== space) ||
      (body?.integrations && body.integrations.space !== space))
  )
    throw Error('The selected sources belong to another workspace.')
  function dispatched(model) {
    if (!space) return
    trace = startTrace(db, space, { provider: 'codex', operation, coverage: 'events', model, project })
    trace.event('request.sent')
    if (operation === 'panes') {
      for (const pane of body.panes) {
        trace.event('source.selected', { item: pane.tab, revision: pane.revision })
      }
      // Correlate the result with a specific previous MCP read without
      // retaining a reusable receipt or sending an identifier to the model.
      for (const item of body.integrations?.items ?? [])
        trace.event('source.selected', { tool: 'mcp', item: item.receipt })
    }
    if (operation === 'linked') {
      for (const item of body.items)
        trace.event('source.selected', { item: item.id, revision: item.revision })
    }
  }
  try {
    const result = await ask(body, signal, dispatched)
    trace?.event('result.received')
    const count =
      operation === 'panes'
        ? result.commands.length + result.edits.length
        : operation === 'linked'
          ? result.changes.length + Number(!!result.views)
          : operation === 'rewrite'
            ? 1
            : 0
    if (count) trace?.event('change.proposed', { count })
    // The reply is the visible answer only. Never include the pane source
    // array, tool receipts, draft base, attached files, history or memory.
    const answer =
      operation === 'desk'
        ? result.body
        : operation === 'panes' || operation === 'linked'
          ? result.answer
          : result.text
    trace?.end('succeeded', { example: { request: body.prompt, result: answer } })
    return { result, ...(trace?.id && { traceId: trace.id }) }
  } catch (error) {
    trace?.end(signal?.aborted ? 'cancelled' : 'failed')
    throw error
  }
}
