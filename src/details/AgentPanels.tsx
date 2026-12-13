import type { DetailProps } from '../types'
import { DetailFrame } from './DetailFrame'
import { WorkerForm } from './WorkerForm'
import { ThreadDiscovery } from './ThreadDiscovery'

export default function AgentPanels(props: DetailProps) {
  return (
    <DetailFrame {...props}>
      {props.panel.kind === 'discover' ? <ThreadDiscovery key={props.p.cwd} /> : <WorkerForm />}
    </DetailFrame>
  )
}
