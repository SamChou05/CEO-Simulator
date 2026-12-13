import { useLayoutEffect, useRef, useState } from 'react'
import { ArrowLeft, Copy, Download, FileJson, FolderOpen, ListChecks } from 'lucide-react'
import type { Project } from '../types'
import { instantiate, type Plan } from './plan'
import { measureFooter } from './measureFooter'
import { maxWorkflowBytes, parseWorkflow, serializeWorkflow } from './workflowJson.mjs'
import { importOwners, reviewOwners, type ImportOwner } from './importOwners.mjs'
import ImportPreview from './ImportPreview'
import './workflowEditor.css'

type Props = {
  p: Project
  plan: Plan
  proposal: boolean
  unavailable?: string
  back: () => void
  apply: (plan: Plan) => boolean
}
type Preview = ReturnType<typeof parseWorkflow>

function download(text: string) {
  const url = URL.createObjectURL(new Blob([text], { type: 'application/json;charset=utf-8' }))
  try {
    const link = document.createElement('a')
    link.href = url
    link.download = 'relay-workflow-v1.json'
    link.click()
  } finally {
    setTimeout(() => URL.revokeObjectURL(url), 1000)
  }
}

// Only Apply can change the draft. This view has no action/dispatch prop.
export default function WorkflowEditor({ p, plan, proposal, unavailable, back, apply }: Props) {
  const [initial] = useState(() => (plan.decisionRefs ? '' : serializeWorkflow(plan, p.workers)))
  // The source is based on the plan that opened the editor. Typing, opening
  // a file or using Ctrl+Enter must never silently accept another tab's edit.
  const [origin, setOrigin] = useState<Plan | undefined>(plan)
  const [text, setText] = useState(initial)
  const [preview, setPreview] = useState<Preview>()
  const [choices, setChoices] = useState(() => new Map<string, ImportOwner>())
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [manualCopy, setManualCopy] = useState('')
  const [discard, setDiscard] = useState(false)
  const [busy, setBusy] = useState(false)
  const editor = useRef<HTMLTextAreaElement>(null)
  const picker = useRef<HTMLInputElement>(null)
  const reviewButton = useRef<HTMLButtonElement>(null)
  const stale = origin !== plan
  const active = importOwners(p)
  const reviewed = reviewOwners(choices, active)
  const workflow = stale ? undefined : preview?.workflow
  const issue = workflow?.steps.findIndex((step) => reviewed.get(step.id)?.warning) ?? -1
  useLayoutEffect(() => {
    if (reviewed !== choices) setChoices(reviewed)
  }, [choices, reviewed])
  useLayoutEffect(() => {
    // Removing or disabling the focused picker or Apply button would let
    // Escape close Missions without offering to keep the JSON edits.
    if (document.activeElement !== document.body) return
    if (reviewButton.current) reviewButton.current.focus()
    else if (stale || unavailable || (workflow && !active.length)) editor.current?.focus()
  }, [stale, plan, unavailable, workflow, issue, active.length])
  useLayoutEffect(() => {
    if (manualCopy) {
      editor.current?.focus()
      editor.current?.select()
    }
  }, [manualCopy])

  function change(value: string) {
    setText(value)
    setError('')
    setNotice('')
    setDiscard(false)
    setPreview(undefined)
    setChoices(new Map())
  }
  function leave() {
    if (manualCopy) {
      setManualCopy('')
      setNotice('')
      editor.current?.focus()
      return
    }
    if (text !== initial || choices.size) setDiscard(true)
    else back()
  }
  async function read(file?: File) {
    if (!file) return
    setDiscard(false)
    setNotice('')
    if (file.size > maxWorkflowBytes) {
      setError('File exceeds 1 MiB. Choose a smaller file. Your JSON and owner choices are unchanged.')
      return
    }
    setBusy(true)
    try {
      const contents = new TextDecoder('utf-8', { fatal: true }).decode(await file.arrayBuffer())
      change(contents.replace(/\r\n?/g, '\n'))
      setNotice('File opened. Preview it before replacing your draft.')
    } catch {
      setError('Could not read this file. Use UTF-8 JSON. Your JSON and owner choices are unchanged.')
    } finally {
      setBusy(false)
      editor.current?.focus()
    }
  }

  async function inspect(action: 'preview' | 'replace' | 'copy' | 'export') {
    if (busy || manualCopy || ((stale || unavailable) && action === 'preview')) return
    setNotice('')
    setError('')
    setDiscard(false)
    let portable: string
    try {
      // Edits to the JSON clear the preview. A change to the destination
      // alone should not discard explicit owner choices or reviewed defaults.
      const parsed = preview ?? parseWorkflow(text, { demo: p.demo, defaultReview: !!p.defaultReview })
      if (action === 'preview' || action === 'replace') {
        if (action === 'replace') setOrigin(plan)
        setPreview(parsed)
        return
      }
      portable = serializeWorkflow(parsed.workflow, [], parsed.owners)
      if (new TextEncoder().encode(portable).length > maxWorkflowBytes)
        throw new Error('Formatted JSON exceeds 1 MiB. Shorten the workflow before sharing.')
    } catch (err) {
      const fault = err as Error & { offset?: number }
      const line = fault.offset == null ? undefined : text.slice(0, fault.offset).split('\n').length
      setError(
        line && !fault.message.includes('line ') ? 'Line ' + line + '. ' + fault.message : fault.message,
      )
      editor.current?.focus()
      if (fault.offset !== undefined) editor.current?.setSelectionRange(fault.offset, fault.offset + 1)
      return
    }
    if (action === 'export') {
      try {
        download(portable)
        setNotice('Download requested for relay-workflow-v1.json.')
      } catch {
        setError('Download unavailable. Use Copy JSON instead.')
      }
      return
    }
    setBusy(true)
    try {
      await navigator.clipboard.writeText(portable)
      setNotice('Workflow JSON copied.')
      editor.current?.focus()
    } catch {
      setManualCopy(portable)
      setNotice('Clipboard unavailable. Use your device’s Copy command on the selected JSON.')
    } finally {
      setBusy(false)
    }
  }

  function assign(stage: string, worker: string) {
    const owner = active.find((w) => w.id === worker)
    if (!workflow || (worker && !owner)) return
    const next = new Map(reviewed)
    if (owner) next.set(stage, owner)
    else next.delete(stage)
    setChoices(next)
  }

  function reviewStage() {
    const control = editor.current
      ?.closest('.ms-json')
      ?.querySelector<HTMLElement>('.ms-json-owner-error :is(select:enabled, button)')
    control?.focus({ preventScroll: true })
    control?.scrollIntoView({ block: 'center' })
  }

  function applyPreview() {
    if (!workflow || issue >= 0 || busy || discard || unavailable) return
    const steps = workflow.steps.map((step) => ({ ...step, worker: reviewed.get(step.id)?.id ?? '' }))
    if (apply(instantiate({ ...workflow, steps })) === false) setOrigin(undefined)
  }

  return (
    <section
      className="ms-json"
      aria-label="Workflow JSON editor"
      onKeyDown={(e) => {
        if (e.key !== 'Escape' || e.nativeEvent.isComposing) return
        e.preventDefault()
        if (discard) {
          setDiscard(false)
          editor.current?.focus()
        } else leave()
      }}
    >
      <div className="ms-row ms-head">
        <span className="ms-symbol">
          <FileJson size={20} />
        </span>
        <div className="ms-fill">
          <h2>Workflow JSON</h2>
          <p className="ms-muted ms-truncate">
            {proposal && 'Lead proposal · '}
            {p.name} · {p.demo ? 'Demo' : 'Live'} · Version 1
          </p>
        </div>
        <button type="button" className="btn" onClick={leave}>
          <ArrowLeft size={14} /> {manualCopy ? 'Back to editor' : 'Back to plan'}
        </button>
      </div>
      {discard && (
        <div className="ms-row ms-wrap ms-confirm" role="alert">
          <span className="ms-fill">Discard the JSON edits and owner choices?</span>
          <button
            type="button"
            autoFocus
            className="btn"
            onClick={() => {
              setDiscard(false)
              editor.current?.focus()
            }}
          >
            Keep editing
          </button>
          <button type="button" className="btn ms-danger" onClick={back}>
            Discard edits
          </button>
        </div>
      )}
      <div className="ms-body">
        <div className="ms-json-source">
          {!manualCopy && (
            <div className="ms-row ms-wrap ms-toolbar">
              <input
                hidden
                ref={picker}
                type="file"
                accept=".json,application/json"
                aria-label="Workflow file"
                onChange={(e) => {
                  read(e.target.files?.[0])
                  e.target.value = ''
                }}
              />
              <button type="button" className="btn" disabled={busy} onClick={() => picker.current?.click()}>
                <FolderOpen size={14} /> Open file
              </button>
              <button type="button" className="btn" disabled={busy} onClick={() => inspect('copy')}>
                <Copy size={14} /> Copy JSON
              </button>
              <button type="button" className="btn" disabled={busy} onClick={() => inspect('export')}>
                <Download size={14} /> Export JSON
              </button>
            </div>
          )}
          <textarea
            ref={editor}
            autoFocus
            aria-label={manualCopy ? 'Portable JSON' : 'Workflow JSON'}
            spellCheck={false}
            autoCapitalize="off"
            autoCorrect="off"
            placeholder="Paste a version 1 workflow or open a JSON file"
            value={manualCopy || text}
            readOnly={busy || !!manualCopy}
            onChange={(e) => change(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && (e.ctrlKey || e.metaKey) && !e.nativeEvent.isComposing) {
                e.preventDefault()
                inspect('preview')
              }
            }}
          />
          <div className="ms-caption ms-muted">
            {error ? (
              <p role="alert" className="ms-danger">
                {error}
              </p>
            ) : (
              <p role="status">
                {notice || 'Check instructions, file paths and agent names before sharing.'}
              </p>
            )}
          </div>
        </div>
        {workflow && preview ? (
          <ImportPreview
            workflow={workflow}
            owners={preview.owners}
            workers={active}
            roster={p.workers}
            choices={reviewed}
            assign={assign}
          />
        ) : (
          <aside className="ms-side ms-json-guide">
            <h3>Import preview</h3>
            <p>
              Edit the JSON or open a file up to 1 MiB. Preview the stages and choose owners before applying.
            </p>
            <dl>
              <dt>Stages</dt>
              <dd>
                Give each stage a unique <code>id</code> and a <code>title</code>. IDs only connect stages in
                this file.
              </dd>
              <dt>Prerequisites</dt>
              <dd>
                List prerequisite IDs in <code>deps</code>. Use <code>[]</code> to start at launch.{' '}
                {p.demo
                  ? 'Leave codeDeps empty in demo projects.'
                  : 'Include an ID in codeDeps to require its code in the receiving checkout.'}
              </dd>
              <dt>Owners</dt>
              <dd>Imported names are suggestions. Only your choices assign agents.</dd>
              <dt>Mission turn limit</dt>
              <dd>Workflow JSON excludes run limits. Applying a workflow clears the current limit.</dd>
            </dl>
          </aside>
        )}
      </div>
      {!manualCopy && unavailable && (
        <div ref={measureFooter} className="ms-footer ms-danger" role="alert">
          {unavailable} You can still copy your JSON.
        </div>
      )}
      {!manualCopy && !unavailable && stale && (
        <div ref={measureFooter} className="ms-row ms-footer ms-wrap ms-json-conflict">
          <div className="ms-fill" role="alert">
            <strong className="ms-danger">The plan changed elsewhere.</strong>
            <p className="ms-truncate" title={plan.goal}>
              {plan.goal || 'Untitled plan'}
            </p>
            <p className="ms-muted">
              {plan.steps.length} {plan.steps.length === 1 ? 'stage' : 'stages'} ·{' '}
              {plan.steps.filter((s) => s.review).length} requiring review
              {typeof plan.turnLimit === 'number' &&
                plan.turnLimit > 0 &&
                ' · ' + plan.turnLimit + '-turn limit'}
            </p>
          </div>
          <button
            type="button"
            key={plan.missionId}
            className="btn"
            disabled={busy || discard}
            onClick={() => inspect('replace')}
          >
            Preview replacement
          </button>
        </div>
      )}
      {!manualCopy && !unavailable && !stale && (
        <div ref={measureFooter} className="ms-row ms-footer">
          {workflow ? (
            <>
              <button
                type="button"
                className="btn primary"
                disabled={busy || discard || issue >= 0}
                onClick={applyPreview}
              >
                Apply to draft
              </button>
              {issue >= 0 ? (
                <div className="ms-fill">
                  <p role="alert" className="ms-danger">
                    An owner needs attention.
                  </p>
                  <button ref={reviewButton} type="button" className="ms-link" onClick={reviewStage}>
                    Review stage {issue + 1}
                  </button>
                </div>
              ) : (
                <div className="ms-fill">
                  <strong>
                    {workflow.steps.length} {workflow.steps.length === 1 ? 'stage' : 'stages'} ·{' '}
                    {workflow.steps.length - reviewed.size} unassigned
                  </strong>
                  <p className="ms-muted">
                    Replaces the draft and clears its turn limit. Tasks start only on launch.
                  </p>
                </div>
              )}
            </>
          ) : (
            <>
              <p className="ms-fill ms-muted">Your draft stays unchanged until you apply the preview.</p>
              <button
                type="button"
                className="btn primary"
                disabled={busy || discard}
                aria-keyshortcuts="Control+Enter Meta+Enter"
                onClick={() => inspect('preview')}
              >
                <ListChecks size={15} /> Preview import
              </button>
            </>
          )}
        </div>
      )}
    </section>
  )
}
