import { useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { X } from 'lucide-react'
import { PanelBoundary } from '../PanelBoundary'
import { useDesign } from '../design/WorkspaceDesign'
import { onDemand } from '../onDemand'
import type { Destination } from './types'
import './workspace-tools.css'

const AppRecovery = onDemand(() => import('./AppRecovery'))
const FrontendTemplate = onDemand(() => import('./FrontendTemplate'))
const ToolTemplates = onDemand(() => import('../design/templates/ToolTemplates'), 'Opening templates…')
const WorkspaceDataTools = onDemand(() => import('./portability/WorkspaceDataTools'), 'Opening backups…')

export default function WorkspaceTools({
  space,
  name,
  close,
}: {
  space: Destination
  name: string
  close: () => void
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  const [tab, choose] = useState<'tools' | 'frontend' | 'backup' | 'app'>('tools')
  const context = useDesign()
  const records = space === 'content' || space === 'operations'
  useLayoutEffect(() => {
    const el = dialog.current!
    el.showModal()
    return () => el.close()
  }, [])
  return createPortal(
    <dialog
      ref={dialog}
      className="workspace-tools"
      aria-label="Workspace tools"
      onKeyDown={(event) => event.stopPropagation()}
      onClick={(event) => event.stopPropagation()}
      onCancel={(event) => {
        event.preventDefault()
        close()
      }}
    >
      <header>
        <div>
          <small>{name}</small>
          <h2>Workspace tools</h2>
        </div>
        <button type="button" className="icon-btn" aria-label="Close workspace tools" onClick={close}>
          <X size={18} />
        </button>
      </header>
      <div role="group" aria-label="Transfers" className="seg">
        <button
          type="button"
          aria-pressed={tab === 'tools'}
          className={tab === 'tools' ? 'chosen' : ''}
          onClick={() => choose('tools')}
        >
          Tool templates
        </button>
        <button
          type="button"
          aria-pressed={tab === 'frontend'}
          className={tab === 'frontend' ? 'chosen' : ''}
          onClick={() => choose('frontend')}
        >
          Full workspace
        </button>
        {space !== 'coding' && (
          <button
            type="button"
            aria-pressed={tab === 'app'}
            className={tab === 'app' ? 'chosen' : ''}
            onClick={() => choose('app')}
          >
            App data
          </button>
        )}
        {records && (
          <button
            type="button"
            aria-pressed={tab === 'backup'}
            className={tab === 'backup' ? 'chosen' : ''}
            onClick={() => choose('backup')}
          >
            Data backups
          </button>
        )}
      </div>
      <PanelBoundary close={close}>
        {!context || (context.space ?? 'coding') !== space ? (
          <p role="alert">Reopen the tools for the active workspace.</p>
        ) : tab === 'app' && space !== 'coding' ? (
          <AppRecovery key={space} space={space} expanded />
        ) : tab === 'frontend' ? (
          <FrontendTemplate close={close} />
        ) : tab === 'backup' && records ? (
          <WorkspaceDataTools space={space} />
        ) : context.frontend.active ? (
          <p>Switch to the built-in view to preview tool templates.</p>
        ) : (
          <ToolTemplates close={close} />
        )}
      </PanelBoundary>
    </dialog>,
    document.body,
  )
}
