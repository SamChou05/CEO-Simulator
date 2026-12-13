import { unique } from '../records'
import type { RoutedProps } from './LazyDetails'
import { ThreadVisit } from '../useRecentThreads'
import { DetailFrame } from './DetailFrame'
import { Thread } from './Thread'
import { Brief } from './Brief'
import { IncomingContext } from './IncomingContext'
import { ShareNote } from './ShareNote'
import { Missing } from './Panel'

function content({ p, panel, snapshot, onVisit }: RoutedProps) {
  switch (panel.kind) {
    case 'thread': {
      // An already-open chat cannot transfer its draft to the first record
      // with a duplicate ID when a new snapshot changes the roster.
      if (snapshot && !unique(snapshot.projects, p.id)) return <Missing />
      const w = unique(p.workers, panel.id)
      return w ? (
        <>
          <Thread w={w} />
          {onVisit && <ThreadVisit visit={onVisit} />}
        </>
      ) : (
        <Missing />
      )
    }
    case 'brief':
      return <Brief />
    case 'incoming':
      return <IncomingContext />
    case 'shareNote':
      return <ShareNote />
    default:
      return <Missing />
  }
}

export default function ConversationPanels(props: RoutedProps) {
  return <DetailFrame {...props}>{content(props)}</DetailFrame>
}
