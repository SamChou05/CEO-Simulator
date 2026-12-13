import { onDemand } from '../onDemand'
import { type ComponentType } from 'react'
import type { DetailProps } from '../types'

export type RoutedProps = DetailProps & { onVisit?: () => void }
type Panels = ComponentType<RoutedProps>

// The workspace and standalone panels share one routing table. Only the
// workspace defers rendering behind its loading and error boundary.
export function detailRoutes(groups: {
  conversations: Panels
  agents: Panels
  tasks: Panels
  messages: Panels
}) {
  return function Details(props: RoutedProps) {
    switch (props.panel.kind) {
      case 'worker':
      case 'discover':
        return <groups.agents {...props} />
      case 'task':
      case 'codeReview':
      case 'issue':
        return <groups.tasks {...props} />
      case 'message':
      case 'sendResult':
      case 'templateRule':
        return <groups.messages {...props} />
      default:
        return <groups.conversations {...props} />
    }
  }
}

// Select the family before importing the frame, styles and dependencies
// so Vite can fetch them in parallel with the requested panel.
export const LazyDetails = detailRoutes({
  conversations: onDemand(() => import('./ConversationPanels')),
  agents: onDemand(() => import('./AgentPanels')),
  tasks: onDemand(() => import('./TaskPanels')),
  messages: onDemand(() => import('./MessagePanels')),
})
