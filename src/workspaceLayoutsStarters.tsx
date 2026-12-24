import { useId, useLayoutEffect, useRef, useState } from 'react'
import { Undo2 } from 'lucide-react'
import type { Prefs } from './preferences'
import { layoutButtonKey } from './workspaceLayoutKeys'
import { lastStarter, switchStarter, type LayoutControls, type Starter } from './workspaceLayoutsStore'

const descriptions = {
  'Team canvas': 'Fit the Map. Hide the sidebar and the desktop Connections panel.',
  'Message flow': 'Fit Messages. Show excerpts and sender colors on Maps across projects.',
  'Code review':
    'Compact List without sidebar or feed. Pinned Files left (360 px), docked chat right (380 px).',
  'Activity watch':
    'Office and sidebar. On wide screens, the feed appears when Files, chat and brief are undocked.',
  'Blocker watch': 'Fit compact tasks and highlight blockers, pending messages and rules that need review.',
  'Pending messages':
    'See unanswered questions and messages waiting for delivery. Preview the text on cards.',
} satisfies Record<Starter, string>

function Diagram({ name }: { name: Starter }) {
  return (
    <svg viewBox="0 0 84 40" fill="currentColor" aria-hidden>
      <rect x="1" y="1" width="82" height="38" rx="5" opacity=".08" />
      {name === 'Team canvas' ? (
        <>
          <path
            d="M20 12h10l12 8 12-8h10M20 28h10l12-8 12 8h10"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.5"
            opacity=".6"
          />
          {[8, 24].map((y) => (
            <g key={y}>
              <rect x="11" y={y} width="14" height="8" rx="2" opacity=".55" />
              <rect x="59" y={y} width="14" height="8" rx="2" opacity=".55" />
            </g>
          ))}
          <rect x="35" y="15" width="14" height="10" rx="2" />
        </>
      ) : name === 'Message flow' ? (
        <>
          <rect x="6" y="11" width="19" height="18" rx="3" opacity=".7" />
          <rect x="59" y="11" width="19" height="18" rx="3" opacity=".45" />
          <path
            d="M29 15h26m-5-4 5 4-5 4M55 25H29m5-4-5 4 5 4"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.6"
          />
        </>
      ) : name === 'Blocker watch' ? (
        <>
          <path d="M15 20h14m13 0h12m-4-4 4 4-4 4" fill="none" stroke="currentColor" strokeWidth="2" />
          {[6, 30, 54].map((x) => (
            <rect key={x} x={x} y={14} width={12} height={12} rx={3} opacity={x === 54 ? 1 : 0.45} />
          ))}
          <rect x="69" y="6" width="10" height="28" rx="3" opacity=".22" />
          <circle cx="74" cy="12" r="3" />
          <path d="M74 18v9" stroke="currentColor" strokeWidth="2" />
        </>
      ) : name === 'Pending messages' ? (
        <>
          {[7, 22].map((y) => (
            <g key={y}>
              <rect x="7" y={y} width="39" height="11" rx="3" opacity=".35" />
              <path d={`M12 ${y + 5.5}h26`} stroke="currentColor" strokeWidth="2" />
            </g>
          ))}
          <circle cx="64" cy="20" r="10" fill="none" stroke="currentColor" strokeWidth="2" />
          <path d="M64 13v7l4 3" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
        </>
      ) : name === 'Code review' ? (
        <>
          <rect x="5" y="5" width="18" height="30" rx="2" opacity=".35" />
          <rect x="58" y="5" width="21" height="30" rx="2" opacity=".22" />
          {[9, 15, 21].map((y) => (
            <rect key={y} x="8" y={y} width="10" height="2" rx="1" />
          ))}
          {[6, 17, 28].map((y) => (
            <rect key={y} x="27" y={y} width="27" height="6" rx="2" opacity=".5" />
          ))}
          <rect x="61" y="9" width="11" height="5" rx="2" />
          <rect x="65" y="17" width="11" height="5" rx="2" opacity=".6" />
          <rect x="61" y="29" width="15" height="3" rx="1.5" opacity=".6" />
        </>
      ) : (
        <>
          <rect x="5" y="5" width="13" height="30" rx="2" opacity=".35" />
          {[24, 41].map((x) => (
            <g key={x}>
              <rect x={x} y="8" width="12" height="9" rx="2" opacity=".6" />
              <rect x={x} y="23" width="12" height="9" rx="2" opacity=".6" />
            </g>
          ))}
          <rect x="59" y="5" width="20" height="30" rx="2" opacity=".2" />
          {[11, 20, 29].map((y) => (
            <g key={y}>
              <circle cx="64" cy={y} r="1.8" />
              <rect x="68" y={y - 1} width="8" height="2" rx="1" opacity=".6" />
            </g>
          ))}
        </>
      )}
    </svg>
  )
}

export function StarterLayouts({
  prefs,
  workspace,
  keepSettings,
}: {
  prefs: Prefs
  workspace: LayoutControls
  keepSettings: boolean
}) {
  const id = useId()
  const [message, setMessage] = useState('')
  const [error, setError] = useState('')
  const previous = lastStarter(workspace.mapKey)
  const choices = useRef<Partial<Record<Starter, HTMLButtonElement | null>>>({})
  const focus = workspace.focusStarter
  useLayoutEffect(() => {
    if (!focus) return
    const button = choices.current[focus.name]
    button?.focus({ preventScroll: true })
    button?.scrollIntoView({ block: 'nearest' })
  }, [focus])
  function activate(name?: Starter) {
    setError('')
    setMessage('')
    try {
      if (!switchStarter(name, prefs, workspace, keepSettings)) {
        setError('Could not apply the layout. Check the available browser storage.')
        return
      }
      // Undo removes its own button while an unfinished draft keeps Settings open.
      if (!name && keepSettings && previous) choices.current[previous]?.focus()
      setMessage(name ? name + ' applied.' : 'Previous layout restored.')
    } catch {
      setError('Could not read layout preferences. Check browser storage and try again.')
    }
  }
  return (
    <section className="workspace-starters" aria-label="Starter layouts" onKeyDown={layoutButtonKey}>
      <div className="starter-heading">
        <h4>Starter layouts</h4>
        {previous && (
          <button type="button" className="link" title="Return to previous layout" onClick={() => activate()}>
            <Undo2 size={14} aria-hidden />
            Undo {previous}
          </button>
        )}
      </div>
      <div className="starter-choices">
        {(Object.keys(descriptions) as Starter[]).map((name, index) => (
          <button
            key={name}
            ref={(button) => {
              choices.current[name] = button
            }}
            type="button"
            aria-label={'Use ' + name}
            aria-describedby={id + index}
            onClick={() => activate(name)}
          >
            <Diagram name={name} />
            <span>
              <strong>{name}</strong>
              <small id={id + index}>{descriptions[name]}</small>
            </span>
          </button>
        ))}
      </div>
      <p>Your theme and card positions stay the same. Undo your last switch here.</p>
      {error && <p role="alert">{error}</p>}
      {message && <p role="status">{message}</p>}
    </section>
  )
}
