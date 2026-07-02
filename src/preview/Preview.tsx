import { useState } from 'react'
import {
  AppWindow,
  ArrowRight,
  Bookmark,
  ExternalLink,
  Link2,
  ListChecks,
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
import { CheckPane, type CheckView } from './Checks'
import { FeedbackPane, useFeedback } from './Feedback'
import { PreviewStage } from './PreviewStage'
import { checkLimit, useReproChecks, viewports } from './repro'
import { validatePreviewUrl } from './url'
import './preview.css'

const deviceIcons = [Monitor, Tablet, Smartphone]
type Side = CheckView | { kind: 'annotate' }

export default function Preview(props: DetailProps) {
  return <ProjectPreview key={props.p.id} {...props} />
}

function ProjectPreview({ p, panel, open, close }: DetailProps) {
  const [input, setInput] = useState('')
  const [error, setError] = useState('')
  const [url, setUrl] = useState('')
  const [revision, setRevision] = useState(0)
  const [viewport, setViewport] = useState<Viewport>(viewports[0])
  const [side, show] = useState<Side>()
  const annotating = side?.kind === 'annotate'
  // Keep the initial owner stable if the roster changes while a draft is open.
  const [worker, setWorker] = useState(() => panel.worker || p.workers.find((w) => !w.archived)?.id || '')
  const bookmarks = useBookmarks(p.id)
  const feedback = useFeedback(url, viewport)
  const store = useReproChecks(p.id)
  const reviewing = side && side.kind !== 'annotate' ? side : undefined
  const editing = !!feedback.draft || (!!reviewing && reviewing.kind !== 'checks')
  const saved = bookmarks.urls.includes(url)
  const saveLabel = saved ? 'Remove bookmark' : 'Bookmark preview'
  const externalOnly = !!url && new URL(url).hostname === '[::1]'
  const current = !!url && url === input

  function back() {
    if (feedback.draft) feedback.setDraft(undefined)
    else if (side?.kind === 'create') show({ kind: 'annotate' })
    else if (reviewing && reviewing.kind !== 'checks') show({ kind: 'checks' })
    else show(undefined)
  }

  function load(address: string) {
    const result = validatePreviewUrl(address, window.location.href)
    if ('error' in result) {
      setError(result.error)
      return false
    }
    setError('')
    setUrl(result.url)
    setInput(result.url)
    setRevision((value) => value + 1)
    if (annotating && new URL(result.url).hostname === '[::1]') show(undefined)
    return true
  }

  return (
    <section
      className="pv"
      onKeyDown={(e) => {
        if (e.key !== 'Escape' || e.nativeEvent.isComposing) return
        if (editing) back()
        else if (input !== url || error) {
          setInput(url)
          setError('')
        } else if (side) back()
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
          {viewports.map((size, index) => {
            const Icon = deviceIcons[index]
            return (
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
            )
          })}
        </div>
        {(store.checks.length > 0 || reviewing) && (
          <button
            className="btn pv-annotate pv-check-toggle"
            aria-label="Checks"
            aria-pressed={!!reviewing}
            disabled={editing}
            title="Reproduction checks"
            onClick={() => show(reviewing ? undefined : { kind: 'checks' })}
          >
            <ListChecks size={15} />
            <span>Checks ({store.checks.length})</span>
          </button>
        )}
        <button
          className="btn pv-annotate"
          disabled={!url || externalOnly || editing}
          aria-pressed={annotating}
          onClick={() => show(annotating ? undefined : { kind: 'annotate' })}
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
      {store.temporary && (
        <small role="status" className="pv-info">
          Checks are in memory only. Browser storage is unavailable. Reloading will lose these changes.
        </small>
      )}
      <div className="pv-workspace">
        {!url || externalOnly ? (
          <div className="pv-empty">
            <AppWindow size={30} />
            {reviewing ? (
              <>
                <h3>Review a saved check</h3>
                <p>Check the URL before opening the app. You’ll repeat the steps and record the result.</p>
              </>
            ) : externalOnly ? (
              <>
                <h3>Open this IPv6 address in a new tab</h3>
                <p>
                  Browsers can block [::1] in the preview’s frame policy. Try localhost if your app also
                  listens there.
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
                  Only open trusted apps. Bookmarks and task drafts include the full URL, so leave out
                  secrets.
                </p>
              </>
            )}
          </div>
        ) : (
          <PreviewStage
            url={url}
            revision={revision}
            viewport={viewport}
            feedback={annotating ? feedback : undefined}
            highlight={side?.kind === 'retest' ? side.check.annotation.rect : undefined}
          />
        )}
        {annotating && (
          <FeedbackPane
            feedback={feedback}
            p={p}
            worker={worker}
            onWorker={setWorker}
            open={open}
            checksFull={store.checks.length >= checkLimit}
            onCheck={(annotation, worker) =>
              show({
                kind: 'create',
                check: { id: crypto.randomUUID(), annotation, worker, expected: '', actual: '' },
              })
            }
            onEdit={(note) => {
              if (note.url !== url || !current) load(note.url)
              setViewport(note.viewport)
              feedback.setDraft(note)
            }}
          />
        )}
        {reviewing && (
          <CheckPane
            p={p}
            open={open}
            view={reviewing}
            store={store}
            show={show}
            cancel={back}
            start={(check) => {
              if (!load(check.annotation.url)) return
              setViewport(check.annotation.viewport)
              show({ kind: 'retest', check })
            }}
          />
        )}
      </div>
      {url && !externalOnly && (
        <small className="pv-info">
          {current
            ? 'Blank preview? The sandbox can block Vite modules, storage or sign-in. Try opening in a new tab.'
            : 'Still previewing ' + url}
        </small>
      )}
    </section>
  )
}
