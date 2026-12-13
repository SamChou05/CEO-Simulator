import { manualMessage, recordPeer } from '../peer-command.mjs'
import { check, required } from '../validation.mjs'
import { missionVersion } from './authority.mjs'

const fields = new Set(['type', 'project', 'key', 'kind', 'mission', 'stage', 'to', 'expectedOwner', 'text'])

// A developer question uses one ordinary question receipt. Never impersonate
// the stage owner, bind their assignment as a waiting sender, or resume it.
export function askMission(c, p, a) {
  check(
    !p.demo && Object.keys(a).every((key) => fields.has(key)),
    'Choose a real mission and ask as yourself.',
  )
  const text = required(a.text, 'Question')
  check(text.length <= 4000, 'Keep the question within 4,000 characters.')
  check(a.key.trim() === a.key && !p.messages.some((m) => m.id === a.key), 'Choose a new message key.')
  const runs = p.missions ?? []
  const matches = runs.filter((run) => run.id === a.mission)
  const tasks = p.tasks.filter((task) => task.id === a.stage)
  check(
    typeof a.mission === 'string' &&
      a.mission.trim() &&
      typeof a.stage === 'string' &&
      a.stage.trim() &&
      matches.length === 1 &&
      tasks.length === 1 &&
      !tasks[0].parent &&
      (!tasks[0].mission || tasks[0].mission === a.mission) &&
      matches[0].steps.filter((step) => step.task === a.stage).length === 1 &&
      !runs.some((run) => run !== matches[0] && run.steps.some((step) => step.task === a.stage)),
    'Choose an available stage in this mission.',
  )
  const recipients = p.workers.filter((worker) => worker.id === a.to)
  const [worker] = recipients
  check(
    typeof a.to === 'string' &&
      a.to.trim() &&
      recipients.length === 1 &&
      worker.provider !== 'claude' &&
      !worker.archived &&
      !c.archiving.has(worker) &&
      a.expectedOwner === missionVersion(p, worker, c.modelCatalog()),
    'The recipient changed. Select an active agent again.',
  )
  const send = {
    id: a.key,
    kind: 'question',
    state: 'sent',
    createdByUser: true,
    at: Date.now(),
    to: worker.id,
    text,
    missionQuestion: a.mission,
    usageRoot: 'task:' + a.stage,
  }
  recordPeer(c, p, manualMessage(a), {
    send,
    byUser: true,
    notice: { kind: 'question', text: 'Asked ' + worker.name, ref: send.id },
  })
  c.pump(p)
  return send.id
}
