import { useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react'
import { X } from 'lucide-react'

export type Shot = { url: string; width: number; height: number }
type Props = { title: string; before: Shot; latest?: Shot; close: () => void }
const dimensions = (shot: Shot) => `${shot.width} × ${shot.height} px`

// The enclosing Preview or Inbox has its own keyboard shortcuts and focus trap.
function viewerKeys(event: KeyboardEvent<HTMLDialogElement>) {
  event.stopPropagation()
  if (event.key !== 'Tab') return
  const items = event.currentTarget.querySelectorAll<HTMLElement>('button, input, [tabindex="0"]')
  const first = items[0],
    last = items[items.length - 1]
  if (document.activeElement === (event.shiftKey ? first : last)) {
    event.preventDefault()
    ;(event.shiftKey ? last : first).focus()
  }
}

export function ScreenshotViewer({ title, before, latest, close }: Props) {
  const dialog = useRef<HTMLDialogElement>(null)
  const view = useRef<HTMLDivElement>(null)
  const aligned = latest && before.width === latest.width && before.height === latest.height
  const [portion, setPortion] = useState(aligned ? 50 : 100)
  const [zoomAt, setZoomAt] = useState<number | null>(null)
  const split = portion > 0 && portion < 100
  const single = latest && !portion ? latest : before

  useLayoutEffect(() => {
    const box = dialog.current!
    box.showModal()
    return () => box.close()
  }, [])

  // Bring the divider into view on zoom. Swapping or wiping must not reset a pan.
  useLayoutEffect(() => {
    const area = view.current!
    if (zoomAt !== null) area.scrollLeft = zoomAt - area.clientWidth / 2
  }, [zoomAt])

  function toggleZoom() {
    const anchor = split ? (before.width * portion) / 100 : 0
    setZoomAt(zoomAt === null ? anchor : null)
  }

  return (
    <dialog
      ref={dialog}
      className="pv-inspect"
      aria-label={title}
      style={{ width: Math.max(480, before.width + 26, (latest?.width ?? 0) + 26) }}
      onKeyDown={viewerKeys}
      onClose={(event) => {
        if (!event.currentTarget.open) close()
      }}
    >
      <div className="pv-row">
        <strong>{title}</strong>
        <button type="button" className="pv-text-button" onClick={toggleZoom}>
          {zoomAt === null ? 'Actual size' : 'Fit'}
        </button>
        <button
          type="button"
          className="icon-btn"
          aria-label="Close screenshot"
          onClick={() => dialog.current?.close()}
        >
          <X size={16} />
        </button>
      </div>
      {latest && (
        <div className="pv-shot-modes" role="group" aria-label="Screenshot view">
          <button type="button" aria-pressed={portion === 100} onClick={() => setPortion(100)}>
            Before
          </button>
          {aligned && (
            <button type="button" aria-pressed={split} onClick={() => setPortion(50)}>
              Split
            </button>
          )}
          <button type="button" aria-pressed={portion === 0} onClick={() => setPortion(0)}>
            Latest manual retest
          </button>
        </div>
      )}
      <small>
        {latest && !aligned
          ? `Different sizes · Before ${dimensions(before)} · Latest ${dimensions(latest)}`
          : dimensions(before)}
      </small>
      <div
        ref={view}
        className="pv-image-view"
        tabIndex={0}
        role="region"
        aria-label="Screenshot area"
        data-fit={zoomAt === null}
        style={{ height: Math.max(120, before.height, latest?.height ?? 0) }}
        key={aligned ? 'pair' : single.url}
      >
        <div className="pv-shot-stack">
          {aligned && latest ? (
            <>
              {/* Clip both sides to keep transparent pixels from exposing the other image. */}
              <img
                src={before.url}
                alt="Before"
                aria-hidden={portion === 0}
                draggable={false}
                style={{ clipPath: `inset(0 ${100 - portion}% 0 0)` }}
              />
              <img
                src={latest.url}
                alt="Latest manual retest"
                aria-hidden={portion === 100}
                draggable={false}
                style={{ clipPath: `inset(0 0 0 ${portion}%)` }}
              />
              {split && <i aria-hidden style={{ left: portion + '%' }} />}
            </>
          ) : (
            <img
              src={single.url}
              alt={latest ? (portion ? 'Before' : 'Latest manual retest') : ''}
              draggable={false}
            />
          )}
        </div>
      </div>
      {aligned && (
        <div className="pv-shot-range">
          Before visible
          <input
            type="range"
            min="0"
            max="100"
            step="1"
            aria-label="Before image visible"
            aria-valuetext={`Before ${portion}%, latest manual retest ${100 - portion}%`}
            value={portion}
            onChange={(event) => setPortion(event.currentTarget.valueAsNumber)}
          />
          <span>{portion}%</span>
        </div>
      )}
    </dialog>
  )
}
