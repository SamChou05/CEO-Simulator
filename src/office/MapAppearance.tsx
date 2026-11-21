import { createContext, useContext, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { Check, Funnel, PanelsTopLeft, Palette, Redo2, RotateCcw, Undo2, Waypoints, X } from 'lucide-react'
import type { Worker } from '../types'
import type { Pair } from './connections'
import type { useMapArrange } from './mapArrange'
import type { Arrangement } from './mapPresets'
import { directedLink } from './mapFlow'
import {
  defaultMapLook,
  detailLabels,
  docks,
  grids,
  headings,
  linkBadges,
  messageColors,
  observeMapLook,
  readMapLook,
  tones,
  writeMapLook,
  type MapLook,
} from './mapAppearanceStore'
import './mapAppearance.css'

type Controls = {
  look: MapLook
  change: (patch: Partial<MapLook>) => void
  temporary: boolean
}
const Appearance = createContext<Controls>({ look: defaultMapLook, change: () => {}, temporary: false })
export function useMapLook() {
  return useContext(Appearance).look
}
export function useMapAppearance() {
  return useContext(Appearance)
}
export function MapAppearanceProvider({ children }: { children: ReactNode }) {
  const [look, setLook] = useState(readMapLook)
  const [temporary, setTemporary] = useState(false)
  useLayoutEffect(
    () =>
      observeMapLook(() => {
        setLook(readMapLook())
        setTemporary(false)
      }),
    [],
  )
  function change(patch: Partial<MapLook>) {
    const next = { ...look, ...patch }
    // An incoming message can reveal the panel during the board's first
    // layout effect, before this provider subscribes to storage updates.
    setLook(next)
    try {
      writeMapLook(next)
    } catch {
      setTemporary(true)
    }
  }
  return <Appearance.Provider value={{ look, change, temporary }}>{children}</Appearance.Provider>
}

const keys = <T extends object>(options: T) => Object.keys(options) as (keyof T)[]
type ArrangeProps = {
  workers: Worker[]
  pairs: Pair[]
  arrange: ReturnType<typeof useMapArrange>
}
const arrangements = {
  rows: {
    label: 'Rows',
    detail: 'Line up cards in team order.',
    cards: [
      [1, 1],
      [19, 1],
      [37, 1],
      [1, 15],
      [19, 15],
      [37, 15],
    ],
  },
  lead: {
    label: 'Lead first',
    detail: 'Put the lead above the team.',
    cards: [
      [19, 1],
      [1, 15],
      [19, 15],
      [37, 15],
    ],
  },
  pairs: {
    label: 'Pairs',
    detail: 'Pair agents with the most links on this layer.',
    cards: [
      [5, 1],
      [33, 1],
      [5, 15],
      [33, 15],
    ],
  },
  flow: {
    label: 'Flow',
    detail: 'Follow arrows down this layer. Agents in a cycle stay side by side.',
    cards: [
      [19, 0],
      [3, 9],
      [35, 9],
      [19, 18],
    ],
  },
}

function Preview({ kind }: { kind: Arrangement }) {
  return (
    <svg width="50" height="24" viewBox="0 0 50 24" aria-hidden>
      {kind === 'lead' && <path d="M25 8V16 M7 16V12H43V16" stroke="currentColor" fill="none" />}
      {kind === 'pairs' && <path d="M12 5H40 M12 19H40" stroke="currentColor" />}
      {kind === 'flow' && <path d="M25 3L9 12 25 21 41 12Z" stroke="currentColor" fill="none" />}
      {arrangements[kind].cards.map(([x, y], i) => (
        <rect
          key={i}
          x={x}
          y={y}
          width="12"
          height={kind === 'flow' ? 6 : 8}
          rx="2"
          fill="currentColor"
          opacity={(kind === 'lead' || kind === 'flow') && i === 0 ? 1 : 0.65}
        />
      ))}
    </svg>
  )
}

function HistoryButton({ arrange, redo = false }: { arrange: ArrangeProps['arrange']; redo?: boolean }) {
  const change = redo ? arrange.next : arrange.last
  const Icon = redo ? Redo2 : Undo2
  const command = redo ? 'Redo' : 'Undo'
  const action = !change
    ? 'arrangement'
    : change === 'move'
      ? 'card move'
      : change === 'reset'
        ? 'layout reset'
        : arrangements[change].label
  const keys = redo ? 'Ctrl+Shift+Z or ⌘⇧Z' : 'Ctrl+Z or ⌘Z'
  const hint = command + ' ' + action + ' · ' + keys + ' on the map'
  return (
    <button
      type="button"
      aria-label={command + ' arrangement'}
      aria-description={hint}
      title={hint}
      aria-disabled={!change || undefined}
      tabIndex={change ? undefined : -1}
      onClick={change ? (redo ? arrange.redo : arrange.undo) : undefined}
    >
      <Icon size={14} aria-hidden /> <span>{command}</span>
    </button>
  )
}

function ArrangeCards({ arrange, workers, pairs }: ArrangeProps) {
  if (new Set(workers.map((w) => w.id)).size !== workers.length) return null
  const single = workers.length < 2
  if (single && !arrange.last && !arrange.next) return null
  const leads = workers.filter((w) => w.lead)
  const lead = leads.length === 1 ? leads[0].id : undefined
  return (
    <fieldset className="map-arrangements">
      <legend>Arrange cards</legend>
      <div className="map-arrange-history">
        <HistoryButton arrange={arrange} />
        <HistoryButton arrange={arrange} redo />
      </div>
      {!single && (
        <div className="map-arrange-options">
          {keys(arrangements).map((kind) => {
            const unavailable =
              kind === 'lead' && !lead
                ? 'Choose a team lead first.'
                : kind === 'pairs' && !pairs.length
                  ? 'No connections on this layer.'
                  : kind === 'flow' && !pairs.some((pair) => pair.links.some(directedLink))
                    ? 'No directed links on this layer.'
                    : undefined
            const { label, detail } = arrangements[kind]
            return (
              <button
                key={kind}
                type="button"
                disabled={!!unavailable}
                data-applied={arrange.last === kind}
                title={unavailable ?? detail}
                aria-description={unavailable ?? detail}
                onClick={() => arrange.preset(kind, lead, pairs)}
              >
                <Preview kind={kind} />
                {label}
              </button>
            )
          })}
        </div>
      )}
      <p role="status">
        {arrange.temporary
          ? 'Card positions are temporary in this tab.'
          : arrange.customized && !arrange.layout.arranged
            ? 'Saved positions will return when the cards fit.'
            : arrange.last === 'reset'
              ? 'Cards now use the automatic layout.'
              : arrange.last === 'flow'
                ? 'Flow keeps cycles together. Drag cards to adjust.'
                : arrange.last || single
                  ? 'Drag cards to adjust this layout.'
                  : pairs.length
                    ? 'Pairs groups peers. Flow follows arrows down.'
                    : 'Pairs and Flow need links on this layer.'}
      </p>
    </fieldset>
  )
}

const priorityHint = 'Priority shows blockers, pending messages, rule reviews and selected routes.'
const focusHint =
  'Show only the selected agent’s lines or the selected pair. Turn off to keep other lines in view.'

export function MapAppearance({
  wide,
  onLayouts,
  hideArrange,
  individual,
  lineCount,
  ...board
}: {
  wide: boolean
  onLayouts?: () => void
  hideArrange?: boolean
  individual?: ReactNode
  lineCount?: number
} & ArrangeProps) {
  const { look, change, temporary } = useContext(Appearance)
  const panel = useRef<HTMLDialogElement>(null)
  const total = board.pairs.length
  const count =
    lineCount === undefined ? undefined : `${lineCount} of ${total} ${total === 1 ? 'line' : 'lines'}`
  const hint = look.priorityLines
    ? ['Priority lines', count, 'Select an agent to see all its connections.'].filter(Boolean).join(' · ')
    : undefined
  const Icon = look.priorityLines ? Funnel : Palette
  return (
    <>
      <button
        type="button"
        aria-haspopup="dialog"
        title={hint ? 'Customize map · ' + hint : 'Customize map'}
        aria-label="Customize map"
        aria-description={hint}
        data-priority={look.priorityLines}
        className="map-appearance-trigger"
        onClick={() => panel.current?.showModal()}
      >
        <Icon size={15} aria-hidden />
        <span>Customize</span>
      </button>
      {createPortal(
        <dialog
          className="map-appearance"
          aria-label="Customize map"
          ref={panel}
          onClick={(event) => {
            if (event.target === event.currentTarget) panel.current?.close()
          }}
          onKeyDown={(event) => event.stopPropagation()}
        >
          <div>
            <div className="map-look-header">
              <Palette size={17} aria-hidden />
              <h2>Customize map</h2>
              {onLayouts && (
                <button
                  type="button"
                  className="map-look-layouts"
                  title="Save or switch workspace layouts"
                  onClick={() => {
                    panel.current?.close()
                    onLayouts()
                  }}
                >
                  <PanelsTopLeft size={14} aria-hidden /> Layouts
                </button>
              )}
              <button
                type="button"
                className="icon-btn"
                aria-label="Close customization"
                onClick={() => panel.current?.close()}
              >
                <X size={16} aria-hidden />
              </button>
            </div>
            <div className="map-look-scroll">
              {!hideArrange && <ArrangeCards {...board} />}
              <fieldset className="map-line-options" aria-label="Map lines">
                <div className="map-card-options">
                  <span>Map lines</span>
                  {count && <output>{count}</output>}
                </div>
                <div className="map-look-options">
                  <button
                    type="button"
                    aria-pressed={!look.priorityLines}
                    onClick={() => change({ priorityLines: false })}
                  >
                    <Waypoints size={14} aria-hidden /> All lines
                  </button>
                  <button
                    type="button"
                    aria-pressed={!!look.priorityLines}
                    aria-description={priorityHint}
                    onClick={() => change({ priorityLines: true })}
                  >
                    <Funnel size={14} aria-hidden /> Priority
                  </button>
                </div>
                <p>{priorityHint}</p>
                <label title={focusHint}>
                  Focus connections
                  <input
                    type="checkbox"
                    role="switch"
                    aria-description={focusHint}
                    checked={look.focusConnections ?? true}
                    onChange={(event) => change({ focusConnections: event.target.checked })}
                  />
                </label>
              </fieldset>
              <fieldset>
                <legend>Card heading</legend>
                <div className="map-look-options">
                  {keys(headings).map((heading) => (
                    <button
                      type="button"
                      key={heading}
                      aria-pressed={look.heading === heading}
                      title={
                        heading === 'exchange'
                          ? 'Show the latest visible message on each card'
                          : heading === 'live'
                            ? 'See current operations on active agents’ cards'
                            : undefined
                      }
                      onClick={() => change({ heading })}
                    >
                      {headings[heading]}
                    </button>
                  ))}
                </div>
                {look.heading === 'live' && (
                  <p>
                    Open a running agent’s heading to inspect current operations. Idle cards and Replay show
                    the task.
                  </p>
                )}
                {look.heading === 'exchange' && (
                  <p>
                    Open a card’s latest message for its receipt. Cards without a visible message show the
                    task.
                  </p>
                )}
              </fieldset>
              <fieldset className="map-card-details" aria-label="Card details">
                <div className="map-card-options">
                  <span>Card details</span>
                  <label>
                    Compact cards
                    <input
                      type="checkbox"
                      role="switch"
                      aria-description="Fit more agents at the current zoom. Narrow maps already use compact cards."
                      checked={!!look.compact}
                      onChange={(event) => change({ compact: event.target.checked })}
                    />
                  </label>
                </div>
                {keys(detailLabels).map((id) => (
                  <label key={id}>
                    {detailLabels[id]}
                    <input
                      type="checkbox"
                      role="switch"
                      checked={look[id]}
                      onChange={(e) => change({ [id]: e.target.checked })}
                    />
                  </label>
                ))}
                <p>Warnings and text-only limits stay visible.</p>
                {individual}
              </fieldset>
              <fieldset className="map-link-details" aria-label="Connections">
                <legend>Connection badges</legend>
                <div className="map-look-options" role="group" aria-label="Connection badges">
                  {keys(linkBadges).map((badges) => (
                    <button
                      type="button"
                      key={badges}
                      aria-pressed={(look.badges ?? 'labels') === badges}
                      onClick={() => change({ badges })}
                    >
                      {linkBadges[badges]}
                    </button>
                  ))}
                </div>
                <label>
                  Preview messages
                  <input
                    type="checkbox"
                    role="switch"
                    checked={!!look.previews}
                    aria-description="Hover or focus a badge to see the latest message in each direction."
                    onChange={(e) => change({ previews: e.target.checked })}
                  />
                </label>
                {look.previews && <p>Hover or focus a badge to see the latest message each way.</p>}
              </fieldset>
              <fieldset>
                <legend>Message and rule colors</legend>
                <div className="map-look-options">
                  {keys(messageColors).map((messageColor) => (
                    <button
                      key={messageColor}
                      type="button"
                      aria-pressed={(look.messageColor ?? 'type') === messageColor}
                      onClick={() => change({ messageColor })}
                    >
                      {messageColors[messageColor]}
                    </button>
                  ))}
                </div>
                {look.messageColor === 'sender' && (
                  <p>
                    Each arrow uses its sender’s color. Select an agent and edit its map label to change the
                    color.
                  </p>
                )}
                {look.messageColor === 'theme' && <p>Use the workspace accent for messages and rules.</p>}
              </fieldset>
              <fieldset>
                <legend>Canvas</legend>
                <div className="map-look-options">
                  {keys(grids).map((grid) => (
                    <button
                      type="button"
                      key={grid}
                      aria-pressed={look.grid === grid}
                      onClick={() => change({ grid })}
                    >
                      {grids[grid]}
                    </button>
                  ))}
                </div>
                <div className="map-look-tones">
                  {keys(tones).map((tone) => (
                    <button
                      type="button"
                      key={tone}
                      aria-pressed={look.tone === tone}
                      data-tone={tone}
                      aria-label={tones[tone] + ' canvas'}
                      title={tones[tone]}
                      onClick={() => change({ tone })}
                    >
                      {look.tone === tone && <Check size={15} aria-hidden />}
                    </button>
                  ))}
                </div>
              </fieldset>
              {wide && (
                <fieldset>
                  <legend>Connections panel</legend>
                  <div className="map-look-options">
                    {keys(docks).map((dock) => (
                      <button
                        type="button"
                        key={dock}
                        aria-pressed={(look.dock ?? 'right') === dock}
                        onClick={() => change({ dock, collapsed: false })}
                      >
                        {docks[dock]}
                      </button>
                    ))}
                  </div>
                </fieldset>
              )}
              {temporary && (
                <p role="alert">This map appearance is temporary. Browser storage is unavailable.</p>
              )}
            </div>
            <div className="map-look-actions">
              <button type="button" className="btn" onClick={() => change(defaultMapLook)}>
                <RotateCcw size={14} aria-hidden />
                Reset style
              </button>
              <button type="button" className="btn primary" onClick={() => panel.current?.close()}>
                Done
              </button>
            </div>
          </div>
        </dialog>,
        document.body,
      )}
    </>
  )
}
