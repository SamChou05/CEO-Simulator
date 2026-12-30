// A connecting lead already owns a reservation and can accept manual work.
// The task stays "working" during a stop and final checkout inspection too.
// Imported model actions have separate final-line authority in Coordinator.
/** @param {import('../src/types').Project} p @param {import('../src/types').Task | undefined} parent */
export function manualLead(p, parent) {
  if (!parent || parent.subagentGrant?.lead || parent.planOnly || parent.status !== 'working') return
  const lead = p.workers.find((w) => w.id === parent.worker)
  if (!lead?.lead || lead.archived) return
  if (p.demo) return lead
  const run = lead.run
  if (run?.task === parent.id && run.key && !run.stop && !run.finishing) return lead
}
