import { useEffect, useRef, useState } from 'react'
import { ImagePlus, X } from 'lucide-react'
import { readPicture, type Picture, type Slot } from './pictures'
import type { ReproCheck } from './repro'
import { prepareScreenshot } from './screenshot'
import './screenshots.css'

function Thumbnail({ image, title }: { image: Blob; title: string }) {
  const [url, setUrl] = useState('')
  const [broken, setBroken] = useState(false)
  const dialog = useRef<HTMLDialogElement>(null)
  const [zoom, setZoom] = useState(false)
  useEffect(() => {
    const src = URL.createObjectURL(image)
    setUrl(src)
    return () => URL.revokeObjectURL(src)
  }, [image])
  if (!url) return null
  if (broken) return <span>Screenshot unavailable</span>
  return (
    <>
      <button
        type="button"
        className="pv-thumbnail"
        aria-label={'Inspect ' + title}
        onClick={() => dialog.current?.showModal()}
      >
        <img src={url} alt={title} draggable={false} onError={() => setBroken(true)} />
      </button>
      <dialog
        ref={dialog}
        className="pv-inspect"
        aria-label={title}
        onKeyDown={(e) => {
          if (e.key === 'Escape') e.stopPropagation()
        }}
        onClose={() => setZoom(false)}
      >
        <div className="pv-row">
          <strong>{title}</strong>
          <button type="button" className="pv-text-button" onClick={() => setZoom(!zoom)}>
            {zoom ? 'Fit' : 'Actual size'}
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
        <div className="pv-image-view">
          <img src={url} alt="" draggable={false} className={zoom ? '' : 'pv-fit'} />
        </div>
      </dialog>
    </>
  )
}

type Source = { project: string; check: ReproCheck }

function SavedImage({ project, check, slot, picture }: Source & { slot: Slot; picture: Picture }) {
  const [image, setImage] = useState<Blob | null>()
  useEffect(() => {
    let active = true
    readPicture(project, check.id, slot, picture)
      .catch(() => undefined)
      .then((blob) => {
        if (active) setImage(blob ?? null)
      })
    return () => {
      active = false
    }
  }, [project, check.id, slot, picture.id])
  const title = slot === 'before' ? 'Before screenshot' : 'Latest retest screenshot'
  return (
    <>
      {image ? (
        <Thumbnail image={image} title={title} />
      ) : (
        <span>{image === null ? 'Screenshot unavailable' : 'Loading…'}</span>
      )}
      <small>Added {new Date(picture.addedAt).toLocaleString()}</small>
    </>
  )
}

export function Comparison({ project, check }: Source) {
  const latest = check.result?.image
  if (!check.before && !latest) return null
  return (
    <div className="pv-comparison">
      <div>
        <strong>Before</strong>
        {check.before ? (
          <SavedImage
            key={check.before.id}
            project={project}
            check={check}
            slot="before"
            picture={check.before}
          />
        ) : (
          <span>No screenshot</span>
        )}
      </div>
      <div>
        <strong>Latest retest</strong>
        {latest ? (
          <SavedImage key={latest.id} project={project} check={check} slot="latest" picture={latest} />
        ) : (
          <span>{check.result ? 'No screenshot' : 'No result yet'}</span>
        )}
      </div>
    </div>
  )
}

export function useSelection() {
  const [image, setImage] = useState<Blob>()
  const [removed, setRemoved] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  async function choose(file: File) {
    setBusy(true)
    setError('')
    setImage(undefined)
    try {
      setImage(await prepareScreenshot(file))
    } catch (error) {
      setError(error instanceof Error ? error.message : 'Could not read this screenshot.')
    } finally {
      setBusy(false)
    }
  }
  function remove() {
    setImage(undefined)
    setRemoved(true)
    setError('')
  }
  return { image, busy, removed, error, choose, remove }
}

export function ScreenshotPicker({
  project,
  check,
  selection,
  before,
}: Source & {
  selection: ReturnType<typeof useSelection>
  before?: Picture
}) {
  const input = useRef<HTMLInputElement>(null)
  const { image, removed, busy, error, remove, choose } = selection
  const saved = !removed && before
  const hasImage = !!(saved || image)
  return (
    <div className="pv-picker">
      <div className="pv-row">
        <input
          ref={input}
          hidden
          type="file"
          accept="image/png,image/jpeg"
          aria-label="Choose screenshot"
          disabled={busy}
          onChange={(event) => {
            const file = event.currentTarget.files?.[0]
            event.currentTarget.value = ''
            if (file) void choose(file)
          }}
        />
        <button
          type="button"
          className="pv-text-button"
          disabled={busy}
          onClick={() => input.current?.click()}
        >
          <ImagePlus size={15} /> {hasImage ? 'Replace screenshot' : 'Add screenshot'}
        </button>
        {hasImage && (
          <button
            type="button"
            className="pv-text-button"
            disabled={busy}
            aria-label="Remove screenshot"
            onClick={remove}
          >
            Remove
          </button>
        )}
      </div>
      <small>
        Choose a cropped PNG or JPEG up to 8 MiB. Only saved in this browser. Draft feedback sends text only.
      </small>
      {busy && <span role="status">Preparing screenshot…</span>}
      {error && <span role="alert">{error}</span>}
      {image ? (
        <Thumbnail image={image} title="Selected screenshot" />
      ) : (
        saved && <SavedImage key={saved.id} project={project} check={check} slot="before" picture={saved} />
      )}
      {image && <small>Check the image for private information before saving.</small>}
    </div>
  )
}
