import { pausedRecipientIndex } from '../../server/paused-recipient.mjs'
import { deliveryHolds, deliveryLabel } from '../messageDelivery'
import type { Message, Project } from '../types'

export { answerSources } from '../../server/peer-answer-source.mjs'

export function answerStatus(p: Project, reply: Message) {
  return pausedRecipientIndex(p)(reply) ? 'Queue paused' : deliveryLabel(reply, deliveryHolds(p)(reply))
}
