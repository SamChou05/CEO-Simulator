import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { ImagePlus } from 'lucide-react'
import { readPicture, type Picture, type Slot } from './pictures'
import type { ReproCheck } from './repro'
import { prepareScreenshot } from './screenshot'
import { ScreenshotViewer, type Shot } from './ScreenshotViewer'
import './screenshots.css'

type Ready = { onReady?: (shot?: Shot) => void }

function Thumbnail({ image, title, onReady }: Ready & { image: Blob; title: string }) {
  const [url, setUrl] = useState('')
  const [shot, setShot] = useState<Shot | null>()
  const [open, show] = useState(false)
  useLayoutEffect(() => {
    const src = URL.createObjectURL(image)
    setUrl(src)
    setShot(undefined)
    show(false)
    return () => URL.revokeObjectURL(src)
  }, [image])
  if (!url) return null
  if (shot === null) return <span>Screenshot unavailable</span>
  function ready(next: Shot | null) {
    setShot(next)
    onReady?.(next ?? undefined)
  }
  return (
    <>
      <button
        type="button"
        className="pv-thumbnail"
        aria-label={'Inspect ' + title}
        disabled={!shot}
        onClick={() => show(true)}
      >
        <img
          key={url}
          src={url}
          alt={title}
          draggable={false}
          onLoad={({ currentTarget }) =>
            ready({ url, width: currentTarget.naturalWidth, height: currentTarget.naturalHeight })
          }
          onError={() => ready(null)}
        />
      </button>
      {open && shot && <ScreenshotViewer title={title} before={shot} close={() => show(false)} />}
    </>
  )
}

type Source = { project: string; check: ReproCheck }

function SavedImage({
  project,
  check,
  slot,
  picture,
  onReady,
}: Source & Ready & { slot: Slot; picture: Picture }) {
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
        <Thumbnail image={image} title={title} onReady={onReady} />
      ) : (
        <span>{image === null ? 'Screenshot unavailable' : 'Loading…'}</span>
      )}
      <small>Added {new Date(picture.addedAt).toLocaleString()}</small>
    </>
  )
}

export function Comparison({ project, check }: Source) {
  if (!check.before && !check.result?.image) return null
  // Retire both URLs and any open viewer together when the evidence changes.
  const key = JSON.stringify([
    project,
    check.id,
    check.editVersion,
    check.before,
    check.result?.image,
    check.result?.at,
  ])
  return <SavedPair key={key} project={project} check={check} />
}

function SavedPair({ project, check }: Source) {
  const [first, setFirst] = useState<Shot>()
  const [last, setLast] = useState<Shot>()
  const [open, show] = useState(false)
  const latest = check.result?.image
  return (
    <div className="pv-comparison">
      <div>
        <strong>Before</strong>
        {check.before ? (
          <SavedImage
            onReady={setFirst}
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
        <strong>Latest manual retest</strong>
        {latest ? (
          <SavedImage onReady={setLast} project={project} check={check} slot="latest" picture={latest} />
        ) : (
          <span>{check.result ? 'No screenshot' : 'No result yet'}</span>
        )}
      </div>
      {first && last && (
        <>
          <button type="button" className="btn pv-compare" onClick={() => show(true)}>
            Compare screenshots
          </button>
          {open && (
            <ScreenshotViewer
              title="Compare screenshots"
              before={first}
              latest={last}
              close={() => show(false)}
            />
          )}
        </>
      )}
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
        saved && (
          <SavedImage
            key={JSON.stringify([project, check.id, saved.id])}
            project={project}
            check={check}
            slot="before"
            picture={saved}
          />
        )
      )}
      {image && <small>Check the image for private information before saving.</small>}
    </div>
  )
}
