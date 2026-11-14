import type { ReactNode } from 'react'
import { BookOpen, Palette, Workflow, X } from 'lucide-react'
import { useLocalText } from './localDrafts'
import type { Panel } from './types'
import './quick-start.css'

type Props = {
  children: ReactNode
  open: (panel: Panel) => void
  demo?: boolean
  closeDemo?: () => void
  busy?: boolean
}

export function QuickStart({ children, open, demo, closeDemo, busy }: Props) {
  const preference = useLocalText(demo ? 'relay:quick-start:demo' : 'relay:quick-start')
  const expanded = !!closeDemo || preference.text !== 'hidden'
  const toggle = closeDemo ? 'Close demo guide' : expanded ? 'Hide quick start' : 'Show quick start'
  return (
    <div className="quick-start" role="group" aria-label="Quick start" data-expanded={expanded}>
      {expanded && children}
      <div className="quick-start-tools">
        {expanded && !closeDemo && (
          <>
            <button
              type="button"
              disabled={busy}
              aria-label="Visual workflow builder"
              title="Plan stages and choose which agents work on them"
              onClick={() => open({ kind: 'missions', tab: 'builder' })}
            >
              <Workflow size={15} aria-hidden />
              <span>
                Visual <span className="quick-long">workflow </span>builder
              </span>
            </button>
            <button
              type="button"
              disabled={busy}
              aria-label="Customize Relay"
              title="Choose workspace colors, text size and layout"
              onClick={() => open({ kind: 'settings', tab: 'workspace' })}
            >
              <Palette size={15} aria-hidden />
              Customize
            </button>
          </>
        )}
        <button
          type="button"
          className="quick-toggle"
          aria-label={toggle}
          title={toggle}
          aria-expanded={closeDemo ? undefined : expanded}
          onClick={closeDemo ?? (() => preference.setText(expanded ? 'hidden' : ''))}
        >
          {expanded ? (
            <X size={15} aria-hidden />
          ) : (
            <>
              <BookOpen size={15} aria-hidden /> Quick start
            </>
          )}
        </button>
      </div>
    </div>
  )
}
