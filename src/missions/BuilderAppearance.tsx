import { useLayoutEffect, useRef, useState } from 'react'
import { Check, Palette, X } from 'lucide-react'
import { grids, tones } from '../office/mapAppearanceStore'
import '../office/mapAppearance.css'

import { fromMap, writeBuilderLook, type BuilderLook as Appearance } from './builderStyleStore'
export function BuilderStyle({ look, set }: { look: Appearance; set: (appearance: Appearance) => void }) {
  const [opened, show] = useState(false)
  const [temporary, warn] = useState(false)
  const dialog = useRef<HTMLDialogElement>(null)
  useLayoutEffect(() => {
    const element = dialog.current
    if (!opened || !element) return
    element.showModal()
    return () => element.close()
  }, [opened])
  function change(patch?: Partial<Appearance>) {
    const next = patch ? { ...look, ...patch } : fromMap()
    set(next)
    try {
      writeBuilderLook(patch ? next : null)
      warn(false)
    } catch {
      warn(true)
    }
  }
  return (
    <>
      <button
        aria-haspopup="dialog"
        title="Canvas style"
        aria-label="Canvas style"
        onClick={() => show(true)}
      >
        <Palette size={15} />
      </button>
      {opened && (
        <dialog
          className="map-appearance wb-style"
          aria-label="Canvas style"
          ref={dialog}
          onCancel={() => show(false)}
          onKeyDown={(e) => {
            if (e.key === 'Escape') e.stopPropagation()
          }}
        >
          <div className="ms-row">
            <Palette size={16} />
            <h3 className="ms-fill">Canvas style</h3>
            <button className="icon-btn" aria-label="Close canvas style" onClick={() => show(false)}>
              <X size={16} />
            </button>
          </div>
          <fieldset>
            <legend>Background</legend>
            <div className="map-look-options">
              {(Object.keys(grids) as Appearance['grid'][]).map((grid) => (
                <button key={grid} aria-pressed={look.grid === grid} onClick={() => change({ grid })}>
                  {grids[grid]}
                </button>
              ))}
            </div>
            <div className="map-look-tones">
              {(Object.keys(tones) as Appearance['tone'][]).map((tone) => (
                <button
                  key={tone}
                  data-tone={tone}
                  aria-label={tones[tone] + ' canvas'}
                  title={tones[tone]}
                  aria-pressed={look.tone === tone}
                  onClick={() => change({ tone })}
                >
                  {look.tone === tone && <Check size={15} />}
                </button>
              ))}
            </div>
          </fieldset>
          <fieldset>
            <legend>Cards</legend>
            <div className="map-look-options">
              <button aria-pressed={!look.agents} onClick={() => change({ agents: false })}>
                Goal first
              </button>
              <button aria-pressed={look.agents} onClick={() => change({ agents: true })}>
                Agent first
              </button>
            </div>
            <label>
              Show avatars
              <input
                type="checkbox"
                checked={look.avatars}
                onChange={() => change({ avatars: !look.avatars })}
              />
            </label>
          </fieldset>
          <fieldset>
            <legend>Handoffs</legend>
            <div className="map-look-options">
              <button aria-pressed={look.curved} onClick={() => change({ curved: true })}>
                Curved
              </button>
              <button aria-pressed={!look.curved} onClick={() => change({ curved: false })}>
                Elbows
              </button>
            </div>
            <label>
              Color by sender
              <input
                type="checkbox"
                checked={look.tinted}
                onChange={() => change({ tinted: !look.tinted })}
              />
            </label>
          </fieldset>
          {temporary && (
            <p className="ms-caution" role="status">
              Changes last until you leave the builder.
            </p>
          )}
          <div className="ms-row">
            <button className="ms-link" onClick={() => change()}>
              Match team map
            </button>
            <span className="ms-fill" />
            <button className="btn primary" onClick={() => show(false)}>
              Done
            </button>
          </div>
        </dialog>
      )}
    </>
  )
}
