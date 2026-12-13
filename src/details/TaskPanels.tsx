import type { DetailProps } from '../types'
import { DetailFrame } from './DetailFrame'
import { CodeReview } from './CodeReview'
import { TaskPanel } from './TaskPanel'
import { IssueDetail } from './IssueDetail'
import { Missing } from './Panel'

function content({ p, panel }: DetailProps) {
  switch (panel.kind) {
    case 'task':
      return <TaskPanel />
    case 'codeReview':
      return <CodeReview />
    case 'issue': {
      const i = p.issues.find((x) => x.id === panel.id)
      return i ? <IssueDetail i={i} /> : <Missing />
    }
    default:
      return <Missing />
  }
}

export default function TaskPanels(props: DetailProps) {
  return <DetailFrame {...props}>{content(props)}</DetailFrame>
}
