import { useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { ChevronRight, Layers, PanelsTopLeft, RotateCcw, X } from 'lucide-react'
import type { MissionScope } from '../missions/scope'
import type { Project, Worker } from '../types'
import { BatchCardStyles } from './BatchCardStyles'
import { CardPresets, CardStylePicker } from './CardStylePicker'
import { MapCard } from './MapCard'
import type { CardExchange } from './MapCardExchange'
import { useMapLook } from './MapAppearance'
import { detailLabels, headings } from './mapAppearanceStore'
import type { CardSettings, useCardSettings } from './mapCardSettings'
import './individual-cards.css'

type Props = {
  p: Project
  workers: Worker[]
  selected?: string
  settings: ReturnType<typeof useCardSettings>
  scope?: MissionScope
  layout: { w: number; h: number; compact: boolean; packed: boolean }
  exchanges?: Map<string, CardExchange>
}

const keys = Object.keys(detailLabels) as (keyof typeof detailLabels)[]
export function IndividualCards({ p, workers, selected, settings, layout, scope, exchanges }: Props) {
  const look = useMapLook()
  const panel = useRef<HTMLDialogElement>(null)
  const [target, select] = useState<string>()
  const [batch, setBatch] = useState(false)
  const options = workers.filter((w) => settings.editable(w.id))
  const customized = options.filter((w) => settings.get(w.id))
  const worker = options.find((w) => w.id === target)
  const card = worker && settings.get(worker.id)
  const styleProps = {
    card,
    visible: card?.avatars ?? look.avatars,
    change: (patch: CardSettings) => worker && settings.change(worker.id, patch),
  }
  const exchange = worker && exchanges?.get(worker.id)
  // Never switch to the next record if the current card leaves this view.
  useLayoutEffect(() => {
    if (target && !worker) {
      panel.current?.close()
      select(undefined)
    }
  }, [target, worker])
  if (!options.length) return null
  return (
    <>
      <button
        type="button"
        className="map-one-card"
        aria-label="Customize individual cards"
        aria-haspopup="dialog"
        aria-expanded={!!worker}
        onClick={() => {
          setBatch(false)
          select((options.find((w) => w.id === selected) ?? customized[0] ?? options[0]).id)
          panel.current?.showModal()
        }}
      >
        <PanelsTopLeft size={15} aria-hidden /> Individual cards
        {customized.length > 0 && <small>{customized.length}</small>}
        <ChevronRight size={14} aria-hidden />
      </button>
      {createPortal(
        <dialog
          ref={panel}
          className="map-appearance individual-cards"
          aria-label="Individual cards"
          onKeyDown={(event) => event.stopPropagation()}
          onClick={(event) => {
            if (event.target === event.currentTarget) panel.current?.close()
          }}
          onClose={(event) => {
            if (!event.currentTarget.open) select(undefined)
          }}
        >
          <div>
            <div className="map-look-header">
              <h2>{batch ? 'Edit multiple cards' : 'Individual cards'}</h2>
              {worker && !batch && options.length > 1 && (
                <button
                  className="btn batch-card-trigger"
                  aria-label="Edit multiple cards"
                  title="Edit multiple cards"
                  type="button"
                  onClick={() => setBatch(true)}
                >
                  <Layers size={14} aria-hidden /> <span>Edit multiple cards</span>
                </button>
              )}
              <button
                type="button"
                className="icon-btn"
                aria-label="Close card settings"
                onClick={() => panel.current?.close()}
              >
                <X size={16} aria-hidden />
              </button>
            </div>
            {worker && batch && (
              <BatchCardStyles
                options={options}
                initial={worker.id}
                settings={settings}
                close={() => panel.current?.close()}
              />
            )}
            {worker && !batch && (
              <>
                <div className="map-look-scroll card-editor">
                  <div className="card-sample">
                    <select
                      aria-label="Agent card"
                      value={worker.id}
                      onChange={(e) => select(e.target.value)}
                    >
                      {options.map((w) => (
                        <option key={w.id} value={w.id}>
                          {w.name}
                          {settings.get(w.id) ? ' · Custom' : ''}
                        </option>
                      ))}
                    </select>
                    <div className="individual-preview" aria-hidden>
                      <div className="team-map-node" inert style={{ width: layout.w, height: layout.h }}>
                        <MapCard
                          p={p}
                          w={worker}
                          scope={scope}
                          settings={card}
                          compact={layout.compact}
                          packed={layout.packed}
                          exchange={exchange}
                          selected={false}
                          onSelect={() => {}}
                          open={() => {}}
                        />
                      </div>
                    </div>
                    <CardPresets {...styleProps} />
                    <p>Presets show the chosen avatar and apply its color. Warnings stay visible.</p>
                  </div>
                  <div className="card-controls">
                    <CardStylePicker {...styleProps} />
                    <fieldset>
                      <legend>Card details</legend>
                      <label>
                        Heading
                        <select
                          value={card?.heading ?? ''}
                          onChange={(e) =>
                            settings.change(worker.id, {
                              heading: (e.target.value as keyof typeof headings) || undefined,
                            })
                          }
                        >
                          <option value="">Map · {headings[look.heading]}</option>
                          {Object.entries(headings).map(([value, label]) => (
                            <option key={value} value={value}>
                              {label}
                            </option>
                          ))}
                        </select>
                      </label>
                      {(card?.heading ?? look.heading) === 'exchange' && !exchange && (
                        <p>Showing the task until a message is visible on this layer.</p>
                      )}
                      {keys.map((key) => (
                        <label key={key}>
                          {detailLabels[key]}
                          <select
                            value={card?.[key] === undefined ? '' : card[key] ? 'yes' : 'no'}
                            onChange={(e) =>
                              settings.change(worker.id, {
                                [key]: e.target.value ? e.target.value === 'yes' : undefined,
                              })
                            }
                          >
                            <option value="">Map · {look[key] ? 'Show' : 'Hide'}</option>
                            <option value="yes">Show</option>
                            <option value="no">Hide</option>
                          </select>
                        </label>
                      ))}
                    </fieldset>
                  </div>
                </div>
                {settings.temporary && (
                  <p className="card-temporary" role="alert">
                    Card settings last only in this tab.
                  </p>
                )}
                <div className="map-look-actions">
                  <button
                    type="button"
                    className="btn"
                    disabled={!card}
                    onClick={() => settings.change(worker.id)}
                  >
                    <RotateCcw size={14} aria-hidden />
                    Use map defaults
                  </button>
                  {!settings.temporary && <span>Applies across layouts and missions in this project</span>}
                  <button type="button" className="btn primary" onClick={() => panel.current?.close()}>
                    Done
                  </button>
                </div>
              </>
            )}
          </div>
        </dialog>,
        document.body,
      )}
    </>
  )
}
