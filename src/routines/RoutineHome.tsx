import { useEffect, useState, type ComponentProps } from 'react'
import { deskRequest } from '../desks/data'
import { Destinations, SpaceIcon, type Navigation } from '../desks/Switcher'
import type { CustomSpace } from '../desks/types'
import Workbench from './Workbench'

type Editor = ComponentProps<typeof Workbench>
type Props = Navigation & {
  workspace: CustomSpace
  visible: boolean
  accounts?: Editor['accounts']
}

export default function RoutineHome({ workspace, visible, accounts, ...navigation }: Props) {
  const [record, setRecord] = useState<Pick<Editor, 'routine' | 'entries'>>()
  const [error, fail] = useState(false)
  const [attempt, retry] = useState(0)
  const space = workspace.id
  useEffect(() => {
    const job = new AbortController()
    fail(false)
    void deskRequest('/routines', { action: 'open', space }, job.signal)
      .then(({ result }) => {
        if (!result?.routine || !Array.isArray(result.entries)) throw Error()
        if (!job.signal.aborted) setRecord(result)
      })
      .catch(() => {
        if (!job.signal.aborted) fail(true)
      })
    return () => job.abort()
  }, [space, attempt])
  return (
    <div className="desk-home" hidden={!visible}>
      {visible && (
        <aside className="desk-side" aria-label="Workspace switcher">
          <div className="brand">
            <img src="/relay.svg" width={30} alt="" />
            Relay
          </div>
          <Destinations {...navigation} active={space} />
        </aside>
      )}
      <div className="desk-stage">
        <div className="desk-top">
          <SpaceIcon name={space} />
          <h1 className="desk-title">{workspace.name}</h1>
        </div>
        {record ? (
          <Workbench
            space={space}
            routine={record.routine}
            entries={record.entries}
            accounts={accounts}
            active={visible}
          />
        ) : error ? (
          <div role="alert" className="desk-line desk-error">
            Could not open this workspace.
            <button type="button" className="btn" onClick={() => retry((n) => n + 1)}>
              Retry
            </button>
          </div>
        ) : (
          <p className="desk-body" role="status">
            Opening workspace…
          </p>
        )}
      </div>
    </div>
  )
}
