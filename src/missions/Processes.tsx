import { useState } from 'react'
import { BookmarkPlus } from 'lucide-react'
import type { MissionProject } from './plan'
import { acceptedLayout } from './reuseStages'
import { useMissionDraft } from './useMissionDraft'
import { useMissionText } from './useMissionText'
import {
  processesKey,
  processSlot,
  readProcesses,
  startProcess,
  validProcess,
  type ProcessShape,
  type SavedProcess,
} from './process'
import { readPlan } from './plan'
import './processes.css'

type Source = { p: MissionProject; run: string }
export function ProcessButtons({ p, run, open }: Source & { open: (save: boolean) => void }) {
  const store = useMissionText(processesKey(p.id))
  if (p.demo) return null
  return (
    <>
      {acceptedLayout(p, { project: p.id, mission: run }) && (
        <button className="btn" onClick={() => open(true)}>
          <BookmarkPlus size={14} aria-hidden /> Save this process
        </button>
      )}
      {store.text && (
        <button className="btn" onClick={() => open(false)}>
          Saved processes
        </button>
      )}
    </>
  )
}

function Guidance({ process }: { process: ProcessShape }) {
  const checks = process.stages.flatMap((step, i) => (step.check ? [i + 1] : []))
  return (
    <>
      {process.decisions && <p>Choose current decisions for the new run. They will apply to every stage.</p>}
      {!!checks.length && (
        <p className="ms-caution">
          Reconfigure checks for {checks.length === 1 ? 'stage' : 'stages'} {checks.join(', ')}. Automatic
          checks and checkout requirements cannot be copied. Enter fresh success criteria and verify the
          result at the required review.
        </p>
      )}
    </>
  )
}

function ProcessRow({
  p,
  process,
  edit,
  remove,
  available,
}: {
  p: MissionProject
  process: SavedProcess
  edit: (process: SavedProcess) => void
  remove: () => void
  available: () => boolean
}) {
  const draft = useMissionDraft(processSlot(p.id, process.id))
  const [confirm, setConfirm] = useState<string>()
  const [error, setError] = useState('')
  const valid = !draft.text || !!readPlan(draft.text, true)
  function current() {
    if (draft.current() && available()) return true
    setError('The process or draft changed. Review the saved list again.')
    return false
  }
  return (
    <li>
      <strong>
        <bdi>{process.name}</bdi>
      </strong>
      <ol>
        {process.stages.map((s, i) => (
          <li key={i}>
            {s.title || 'Enter a new stage goal'}
            {s.review && ' · Review required'}
          </li>
        ))}
      </ol>
      <Guidance process={process} />
      {!valid && <p role="alert">This draft is unreadable. Discard it to start again.</p>}
      {error && <p role="alert">{error}</p>}
      <div className="ms-row ms-wrap">
        {confirm === draft.text ? (
          <>
            <button className="btn" onClick={() => setConfirm(undefined)}>
              Cancel
            </button>
            <button
              className="btn ms-danger"
              onClick={() => {
                if (!current()) return
                if (draft.text) draft.setText('')
                else remove()
                setConfirm(undefined)
              }}
            >
              {draft.text ? 'Confirm discard' : 'Confirm deletion'}
            </button>
          </>
        ) : (
          <>
            <button
              className="btn primary"
              disabled={!valid}
              onClick={() => {
                if (!current()) return
                if (!draft.text && !draft.setText(JSON.stringify(startProcess(process, p.defaultReview))))
                  return
                edit(process)
              }}
            >
              {draft.text ? 'Resume process draft' : 'Prepare new run'}
            </button>
            <button className="ms-link" onClick={() => setConfirm(draft.text)}>
              {draft.text ? 'Discard draft' : 'Delete process'}
            </button>
          </>
        )}
      </div>
    </li>
  )
}

function SaveProcess({
  p,
  run,
  entries,
  save,
  cancel,
}: Source & {
  entries: SavedProcess[]
  save: (process: SavedProcess) => void
  cancel: () => void
}) {
  const current = acceptedLayout(p, { project: p.id, mission: run })
  const [shape] = useState(current)
  const [name, setName] = useState('')
  const [stages, setStages] = useState(shape?.stages ?? [])
  const [id] = useState(() => crypto.randomUUID())
  if (!shape || JSON.stringify(shape) !== JSON.stringify(current))
    return <p role="alert">The accepted stages changed. Reopen this process from mission progress.</p>
  const next = { id, name: name.trim(), stages, decisions: shape.decisions }
  const duplicate = entries.some((x) => x.name.toLowerCase() === next.name.toLowerCase())
  const valid = validProcess(next)
  const number = (ids: string[]) => ids.map((x) => x.slice(6)).join(', ')
  return (
    <>
      <h3>Save this process</h3>
      <p>
        Save the stage order, prerequisites and review requirements in this browser. Only new text entered
        here is saved. Leave out private details.
      </p>
      <p className="ms-muted">
        Each run needs a new issue or goal, owners and a turn limit. Links, decisions, accounts, approvals,
        results and schedules stay behind.
      </p>
      <label className="ms-field">
        Process name
        <input
          autoFocus
          maxLength={80}
          placeholder="For example, repair and verify"
          value={name}
          onChange={(e) => setName(e.target.value)}
        />
      </label>
      <Guidance process={shape} />
      <ol className="ms-process-list">
        {stages.map((s, index) => (
          <li key={index}>
            <label className="ms-field">
              Stage {index + 1} goal
              <input
                maxLength={200}
                value={s.title}
                placeholder="Optional reusable instruction"
                onChange={(e) => {
                  const title = e.target.value
                  setStages(stages.map((row, i) => (i === index ? { ...row, title } : row)))
                }}
              />
            </label>
            <div className="ms-muted">
              {s.deps.length ? 'After ' + number(s.deps) : 'No prerequisites'}
              {!!s.codeDeps.length && ' · Code required from ' + number(s.codeDeps)}
              {s.check && ' · Reconfigure check'}
            </div>
            <label className="ms-check ms-row">
              <input
                type="checkbox"
                checked={s.review}
                disabled={shape.stages[index].review}
                onChange={() =>
                  setStages(stages.map((row, i) => (i === index ? { ...row, review: !s.review } : row)))
                }
              />
              Require review of stage {index + 1}
            </label>
          </li>
        ))}
      </ol>
      {duplicate && <p role="alert">Choose a different process name.</p>}
      {next.name && !valid && (
        <p role="alert">Use plain text without credentials in the process name and goals.</p>
      )}
      <div className="ms-row ms-wrap">
        <button className="btn" onClick={cancel}>
          Cancel
        </button>
        <button className="btn primary" disabled={duplicate || !valid} onClick={() => save(next)}>
          Save process
        </button>
        <span className="ms-muted">Saving starts nothing.</span>
      </div>
    </>
  )
}

export default function Processes({
  p,
  run,
  saving,
  back,
  edit,
}: Source & {
  saving: boolean
  back: () => void
  edit: (process: SavedProcess) => void
}) {
  const store = useMissionText(processesKey(p.id))
  const entries = readProcesses(store.text)
  const [saved, setSaved] = useState(false)
  const [error, setError] = useState('')
  function write(rows: SavedProcess[]) {
    if (!store.current()) {
      setError('The saved list changed. Review it again.')
      return false
    }
    store.setText(rows.length ? JSON.stringify(rows) : '')
    return true
  }
  return (
    <section className="ms-layout-scroll" aria-label="Mission processes">
      <div className="ms-layout-content ms-process-content">
        {!entries ? (
          <p role="alert">The saved process list is unreadable. Browser data was left untouched.</p>
        ) : saving && !saved ? (
          <SaveProcess
            p={p}
            run={run}
            entries={entries}
            save={(row) => {
              if (write([row, ...entries])) setSaved(true)
            }}
            cancel={back}
          />
        ) : (
          <>
            {saved && <p role="status">Process saved. No work has started.</p>}
            <p>
              Prepare a separate draft for a new issue. Review the owners, decisions and turn limit before
              launching.
            </p>
            {!entries.length && <p>No saved processes.</p>}
            <ul className="ms-process-list">
              {entries.map((process) => (
                <ProcessRow
                  key={process.id}
                  p={p}
                  process={process}
                  available={store.current}
                  edit={edit}
                  remove={() => write(entries.filter((row) => row !== process))}
                />
              ))}
            </ul>
          </>
        )}
        {error && <p role="alert">{error}</p>}
        {store.temporary && <p role="status">Storage unavailable. Changes stay in this tab until reload.</p>}
      </div>
    </section>
  )
}
