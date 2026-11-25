import { useState } from 'react'
import { Check, Columns2, Maximize2, SquareTerminal } from 'lucide-react'
import { sessionLabel, splitTarget, type SplitTarget } from './split'
import { useTerminal, type TerminalSource } from './useTerminal'

type Slot = 0 | 1
type Pair = { left: Slot; targets: [SplitTarget, SplitTarget] }

export function useTerminalPanes(
  project: string,
  worker: string,
  initialSession: string | null | undefined,
  foreground: boolean | undefined,
  docked: boolean,
) {
  const [sources, setSources] = useState<[TerminalSource?, TerminalSource?]>([{ initialSession }])
  const [pair, setPair] = useState<Pair>()
  const [focused, setFocused] = useState<Slot>(0)
  // Keep the surviving host and its socket mounted, even when the user
  // expands the right pane and then splits again.
  const panes = [
    useTerminal(project, worker, sources[0], focused === 0, pair?.targets[0], foreground, docked),
    useTerminal(project, worker, sources[1], focused === 1, pair?.targets[1], foreground, docked),
  ]
  function split(current: SplitTarget, other: SplitTarget) {
    const source = { initialSession: other.id, target: other }
    setSources(focused === 0 ? [sources[0], source] : [source, sources[1]])
    setPair({ left: focused, targets: focused === 0 ? [current, other] : [other, current] })
    panes[focused].focus()
  }
  function focus(slot: Slot, only = false) {
    if (only) {
      setSources(slot === 0 ? [sources[0]] : [undefined, sources[1]])
      setPair(undefined)
    }
    setFocused(slot)
    panes[slot].focus()
  }
  return { panes, current: panes[focused], pair, focused, split, focus, setFocused }
}

function paneStatus(pane: ReturnType<typeof useTerminal>, focused: boolean) {
  if (!pane.connected) return 'Disconnected'
  if (!pane.session) return pane.error ? 'Unavailable' : 'Connecting…'
  if (pane.session.exit) return 'Exited'
  if (pane.session.stopping) return 'Stopping…'
  return focused ? 'Active' : ''
}

type Props = {
  view: ReturnType<typeof useTerminalPanes>
  canSplit: boolean
  reset: () => void
}

export function TerminalPanes({ view, canSplit, reset }: Props) {
  const { focused, pair, current, panes } = view
  const { active, sessions, running, catalog } = current
  const target = (id: string) =>
    canSplit && catalog?.root ? splitTarget(sessions, running, id, catalog.root, catalog.cwd) : undefined
  const selected = target(active)
  const order: Slot[] = pair ? (pair.left === 0 ? [0, 1] : [1, 0]) : [focused]
  return (
    <>
      {!pair && (
        <div className="term-tabs">
          {sessions.map((s) => {
            const label = sessionLabel(sessions, s)
            const peer = selected && s.id !== active ? target(s.id) : undefined
            return (
              <div className="term-tab" key={s.id}>
                <button
                  aria-pressed={active === s.id}
                  onClick={() => {
                    reset()
                    current.send({ type: 'attach', id: s.id })
                  }}
                >
                  {s.exit?.exitCode === 0 && !s.exit.signal ? (
                    <Check size={13} />
                  ) : (
                    <i className={'dot ' + (s.exit ? 'failed' : 'working')} />
                  )}
                  {label}
                </button>
                {peer && selected && (
                  <button
                    className="term-split"
                    aria-label={'Split with ' + label}
                    title={'Show ' + selected.label + ' and ' + label + ' side by side'}
                    onClick={() => {
                      reset()
                      view.split(selected, peer)
                    }}
                  >
                    <Columns2 size={14} aria-hidden /> Split
                  </button>
                )}
              </div>
            )
          })}
        </div>
      )}
      <div className="term-panes" data-split={!!pair}>
        {order.map((slot) => {
          const pane = panes[slot]
          const { session, connected } = pane
          const label = pair?.targets[slot].label
          const state = paneStatus(pane, focused === slot)
          return (
            <div
              key={slot}
              className="term-pane"
              data-active={focused === slot}
              role={pair ? 'group' : undefined}
              aria-label={label}
            >
              {pair && (
                <div className="term-pane-bar">
                  <button
                    className="term-focus"
                    aria-label={'Focus ' + label}
                    aria-pressed={focused === slot}
                    title={'Focus ' + label}
                    onClick={() => view.focus(slot)}
                  >
                    <SquareTerminal size={15} aria-hidden />
                    <bdi>{label}</bdi>
                    {state && <small>{state}</small>}
                  </button>
                  <button
                    className="term-only"
                    aria-label={'Show only ' + label}
                    title={'Show only ' + label + ' and leave both sessions running'}
                    onClick={() => view.focus(slot, true)}
                  >
                    <Maximize2 size={13} aria-hidden /> <span>Show only</span>
                  </button>
                </div>
              )}
              <div className="term-screen">
                <div
                  className="term-host"
                  ref={pane.host}
                  onFocusCapture={() => view.setFocused(slot)}
                  onPointerDownCapture={() => view.setFocused(slot)}
                  onKeyDown={(e) => e.stopPropagation()}
                />
                {!session &&
                  (pair ? (
                    <div className="term-empty" role="status">
                      {pane.error || (connected ? 'Connecting…' : 'Waiting for the local server')}
                    </div>
                  ) : (
                    <div className="term-empty">
                      <SquareTerminal size={27} />
                      <strong>
                        {!connected
                          ? 'Waiting for the local server'
                          : sessions.length
                            ? 'Select a terminal tab to reconnect'
                            : 'Start a terminal in this checkout'}
                      </strong>
                      <span>{catalog?.cwd}</span>
                      {connected && (
                        <small>
                          Choose New shell or review an action from relay.json or package.json. Shells use
                          your local account and stay running while Relay’s server is open.
                        </small>
                      )}
                    </div>
                  ))}
              </div>
            </div>
          )
        })}
      </div>
    </>
  )
}
