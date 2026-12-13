import type { DetailProps } from '../types'
import { DetailFrame } from './DetailFrame'
import { ComposeMessage, MessageDetail } from './Messages'
import { SendResult } from './SendResult'
import { ShareReply } from './ShareReply'
import { CompletionRuleEditor } from './CompletionRuleEditor'
import { Missing } from './Panel'

function content({ p, panel }: DetailProps) {
  switch (panel.kind) {
    case 'message': {
      if (panel.replyReview) return <ShareReply />
      if (panel.taskRule && panel.worker && panel.source)
        return <CompletionRuleEditor from={panel.worker} to={panel.source} />
      const m = p.messages.find((x) => x.id === panel.id)
      return m ? <MessageDetail m={m} /> : panel.id ? <Missing /> : <ComposeMessage />
    }
    case 'sendResult':
      return <SendResult />
    case 'templateRule':
      return panel.ruleSuggestion && panel.worker && panel.source ? (
        <CompletionRuleEditor from={panel.worker} to={panel.source} />
      ) : (
        <Missing />
      )
    default:
      return <Missing />
  }
}

export default function MessagePanels(props: DetailProps) {
  return <DetailFrame {...props}>{content(props)}</DetailFrame>
}
