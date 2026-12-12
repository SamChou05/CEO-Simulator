import { useState } from 'react'
import {
  AppWindow,
  ArrowRight,
  Bookmark,
  ExternalLink,
  Link2,
  Monitor,
  RefreshCw,
  ScanLine,
  Smartphone,
  Tablet,
  X,
} from 'lucide-react'
import type { DetailProps } from '../types'
import type { Viewport } from './annotations'
import { useBookmarks } from './bookmarks'
import { FeedbackPane, useFeedback } from './Feedback'
import { PreviewStage } from './PreviewStage'
import { validatePreviewUrl } from './url'
import './preview.css'

const devices = [
  { Icon: Monitor, size: { name: 'Desktop', width: 1280, height: 800 } },
  { Icon: Tablet, size: { name: 'Tablet', width: 768, height: 1024 } },
  { Icon: Smartphone, size: { name: 'Mobile', width: 390, height: 844 } },
]

export default function Preview(props: DetailProps) {
  return <ProjectPreview key={props.p.id} {...props} />
}

function ProjectPreview({ p, panel, open, close }: DetailProps) {
  const [input, setInput] = useState('')
  const [error, setError] = useState('')
  const [url, setUrl] = useState('')
  const [revision, setRevision] = useState(0)
  const [viewport, setViewport] = useState<Viewport>(devices[0].size)
  const [annotating, setAnnotating] = useState(false)
  const [worker, setWorker] = useState(panel.worker ?? '')
  const bookmarks = useBookmarks(p.id)
  const feedback = useFeedback(url, viewport)
  const editing = !!feedback.draft
  const saved = bookmarks.urls.includes(url)
  const saveLabel = saved ? 'Remove bookmark' : 'Bookmark preview'
  const externalOnly = !!url && new URL(url).hostname === '[::1]'
  const current = !!url && url === input

  function load(address: string) {
    const result = validatePreviewUrl(address, window.location.href)
    if ('error' in result) {
      setError(result.error)
      return
    }
    setError('')
    setUrl(result.url)
    setInput(result.url)
    setRevision((value) => value + 1)
    if (new URL(result.url).hostname === '[::1]') setAnnotating(false)
  }

  return (
    <section
      className="pv"
      onKeyDown={(e) => {
        if (e.key !== 'Escape' || e.nativeEvent.isComposing) return
        if (editing) feedback.setDraft(undefined)
        else if (input !== url || error) {
          setInput(url)
          setError('')
        } else if (annotating) setAnnotating(false)
        else return
        e.preventDefault()
      }}
    >
      <div className="pv-head">
        <div className="pv-symbol">
          <AppWindow size={20} />
        </div>
        <div className="pv-heading">
          <h2>App preview</h2>
          <small>
            {p.name}
            {p.demo && ' · Demo project'}
          </small>
        </div>
        <div className="pv-devices" role="group" aria-label="Viewport">
          {devices.map(({ Icon, size }) => (
            <button
              key={size.name}
              aria-label={size.name}
              title={size.name + ' · ' + size.width + ' × ' + size.height}
              aria-pressed={size === viewport}
              disabled={editing}
              onClick={() => setViewport(size)}
            >
              <Icon size={15} />
              <span>{size.name}</span>
            </button>
          ))}
        </div>
        <button
          className="btn pv-annotate"
          disabled={!url || externalOnly || editing}
          aria-pressed={annotating}
          onClick={() => setAnnotating(!annotating)}
        >
          <ScanLine size={15} />
          Annotate{feedback.notes.length ? ' (' + feedback.notes.length + ')' : ''}
        </button>
        <button className="icon-btn" title="Close" aria-label="Close preview" onClick={close}>
          <X size={18} />
        </button>
      </div>

      <form
        className="pv-address"
        onSubmit={(e) => {
          e.preventDefault()
          load(input)
        }}
      >
        <div className="pv-input">
          <Link2 size={16} />
          <input
            autoFocus
            autoComplete="off"
            autoCapitalize="none"
            spellCheck={false}
            inputMode="url"
            aria-label="Dev server URL"
            placeholder="http://localhost:5173"
            value={input}
            aria-invalid={!!error}
            disabled={editing}
            onChange={(e) => {
              setInput(e.target.value)
              setError('')
            }}
          />
        </div>
        <button className="btn primary" disabled={!input.trim() || editing}>
          Load <ArrowRight size={14} />
        </button>
        <button
          type="button"
          className="icon-btn"
          aria-label="Reload preview"
          title="Reload start URL"
          disabled={!url || externalOnly || editing}
          onClick={() => load(url)}
        >
          <RefreshCw size={16} />
        </button>
        <button
          type="button"
          className="icon-btn"
          aria-label={saveLabel}
          title={saveLabel + ' · Full URL saved in this browser'}
          aria-pressed={saved}
          disabled={!current}
          onClick={() => bookmarks.toggle(url)}
        >
          <Bookmark size={16} fill={saved ? 'currentColor' : 'none'} />
        </button>
        {current ? (
          <a
            className="btn pv-external"
            aria-label="Open in new tab"
            title="Open start URL in a new tab"
            target="_blank"
            rel="noopener noreferrer"
            referrerPolicy="no-referrer"
            href={url}
          >
            <ExternalLink size={15} />
            <span>Open in new tab</span>
          </a>
        ) : (
          <button className="btn pv-external" type="button" disabled aria-label="Open in new tab">
            <ExternalLink size={15} />
            <span>Open in new tab</span>
          </button>
        )}
      </form>
      {error && (
        <div role="alert" className="pv-error">
          {error}
        </div>
      )}
      {bookmarks.urls.length > 0 && (
        <div className="pv-bookmarks" role="group" aria-label="Project bookmarks">
          <Bookmark size={14} />
          {bookmarks.urls.map((address) => (
            <div key={address} className="pv-chip">
              <button
                title={address}
                aria-pressed={url === address}
                disabled={editing}
                onClick={() => load(address)}
              >
                {address}
              </button>
              <button
                title="Remove bookmark"
                aria-label={'Remove bookmark ' + address}
                onClick={() => bookmarks.toggle(address)}
              >
                <X size={13} />
              </button>
            </div>
          ))}
        </div>
      )}
      {bookmarks.temporary && (
        <small role="status" className="pv-info">
          Bookmarks are in memory only. Browser storage is unavailable.
        </small>
      )}
      {!url || externalOnly ? (
        <div className="pv-empty">
          <AppWindow size={30} />
          {externalOnly ? (
            <>
              <h3>Open this IPv6 address in a new tab</h3>
              <p>
                Browsers can block [::1] in the preview’s frame policy. Try localhost if your app also listens
                there.
              </p>
            </>
          ) : (
            <>
              <h3>Preview a running app</h3>
              <p>
                Start your dev server and enter its full HTTP or HTTPS URL above. Use localhost or 127.x.x.x
                on a different port from Relay.
              </p>
              <p>
                Only open trusted apps. Bookmarks and task drafts include the full URL, so leave out secrets.
              </p>
            </>
          )}
        </div>
      ) : (
        <>
          <div className="pv-workspace">
            <PreviewStage
              url={url}
              revision={revision}
              viewport={viewport}
              feedback={annotating ? feedback : undefined}
            />
            {annotating && (
              <FeedbackPane
                feedback={feedback}
                p={p}
                worker={worker}
                onWorker={setWorker}
                open={open}
                onEdit={(note) => {
                  if (note.url !== url || !current) load(note.url)
                  setViewport(note.viewport)
                  feedback.setDraft(note)
                }}
              />
            )}
          </div>
          <small className="pv-info">
            {current
              ? 'Blank or blocked? The sandbox can limit scripts, storage and sign-in. Try opening in a new tab.'
              : 'Still previewing ' + url}
          </small>
        </>
      )}
    </section>
  )
}
