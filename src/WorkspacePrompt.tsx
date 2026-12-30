import type { WorkspaceDraft } from './routines/workspaceDrafts'
import { designerBook, useDesignerRequest } from './frontends/designerBook'
import { LegacyPrompt } from './frontends/LegacyPrompt'
import { DesignerDrafts } from './frontends/DesignerDrafts'
import './frontends/frontend.css'
import { useDesignAccount, DesignAccount } from './design/DesignAccount'
import { generateDesign, type Failure, type GenerationPhase } from './design/generate'
import { DesignCode, ComponentAccess } from './design/DesignCode'
import { useLocalText } from './localDrafts'
import { DesignHistory, DesignReview, useDesign, type Design } from './design/WorkspaceDesign'
import { lazy, Suspense, useRef, useLayoutEffect, useState } from 'react'
import { Sparkles, ArrowRight, RotateCcw } from 'lucide-react'
import type { WorkspacePrefs, Prefs } from './preferences'
import { navigation, interfaceFonts, corners } from './workspaceAppearance'
import { workspacePrompt } from './parseWorkspacePrompt'
import './workspace-prompt.css'

const FullEditor = lazy(() => import('./frontends/Editor'))
type PromptProps = {
  draft?: WorkspaceDraft
  onHandled?: () => void
  ui?: WorkspacePrefs
  prompt?: { text: string }
  onBusy?: (busy: boolean) => void
  close: () => void
}
export function WorkspacePrompt(props: PromptProps) {
  const ctx = useDesign()
  const [working, setWorking] = useState(false)
  const [dirty, markDirty] = useState(false)
  const [choice, choose] = useState<{ prompt?: PromptProps['prompt']; full: boolean }>()
  // Deliver a shortcut request once to its intended editor. Switching modes
  // later should restore that editor's draft, not replay the original shortcut.
  const manual = choice && choice.prompt === props.prompt
  // A project switch can remount the editor while Settings still holds the
  // earlier shortcut. Do not seed that request into the next project.
  const owner = useRef({ prompt: props.prompt, scope: ctx?.frontend?.draftScope })
  if (owner.current.prompt !== props.prompt)
    owner.current = { prompt: props.prompt, scope: ctx?.frontend?.draftScope }
  const seed = manual || owner.current.scope !== ctx?.frontend?.draftScope ? undefined : props.prompt
  const full = manual ? choice.full : seed?.text ? /^full(?:\s|$)/i.test(seed.text) : !!ctx?.frontend?.active
  function switchEditor(next: boolean) {
    if (next !== full) choose({ prompt: props.prompt, full: next })
  }
  useLayoutEffect(() => props.onBusy?.(working), [working, props.onBusy])
  if (!ctx?.frontend) return <ToolsPrompt {...props} />
  return (
    <>
      <div className="front-mode" role="group" aria-label="Customization scope">
        <button
          type="button"
          disabled={working || dirty || !!ctx.frontend.preview}
          aria-pressed={!full}
          onClick={() => switchEditor(false)}
        >
          Tools & layout
        </button>
        <button
          type="button"
          disabled={working || dirty || !!ctx.preview}
          aria-pressed={full}
          onClick={() => switchEditor(true)}
        >
          Full workspace
        </button>
      </div>
      <DesignerDrafts
        key={ctx.frontend.draftScope}
        draft={props.draft}
        onHandled={props.onHandled}
        mode={full ? 'full' : 'tools'}
        busy={working}
        locked={dirty}
        select={switchEditor}
      />
      {full ? (
        <Suspense fallback={<p role="status">Opening editor…</p>}>
          <FullEditor dirtyChanged={markDirty} prompt={seed} close={props.close} busy={setWorking} />
        </Suspense>
      ) : (
        <ToolsPrompt
          key={ctx.frontend.draftScope}
          {...props}
          dirtyChanged={markDirty}
          prompt={seed}
          onBusy={setWorking}
        />
      )}
    </>
  )
}
function ToolsPrompt({
  ui,
  prompt,
  onBusy,
  close,
  dirtyChanged,
}: PromptProps & { dirtyChanged?: (dirty: boolean) => void }) {
  const ctx = useDesign()
  const layout = ctx?.layoutDraft
  const codeDesign = layout?.code?.design ?? ctx?.design
  const selection = useDesignAccount(ctx?.space ?? 'coding', ctx?.accounts)
  const blocked = selection.multiple && !!selection.problem
  const usingCodex = useRef(false)
  const [phase, setPhase] = useState<GenerationPhase>()
  const reviewSetting = useLocalText('relay:review-components:v1' + (ctx?.space ? ':' + ctx.space : ''))
  const auto = reviewSetting.text !== 'off'
  const busy = !!phase
  useLayoutEffect(() => onBusy?.(busy), [busy, onBusy])
  const dirtyCode = !!layout?.code
  useLayoutEffect(() => dirtyChanged?.(dirtyCode), [dirtyCode, dirtyChanged])
  const [rejected, reject] = useState<Failure>()
  const job = useRef<AbortController | null>(null)
  const [error, setError] = useState('')
  function cancel() {
    job.current?.abort()
    job.current = null
    setPhase(undefined)
  }
  useLayoutEffect(
    () => () => {
      job.current?.abort()
      job.current = null
    },
    [prompt],
  )
  // An old account's failure or automatic repair must not follow a new selection.
  useLayoutEffect(() => {
    if (!usingCodex.current) return
    if (job.current) cancel()
    setError(rejected?.reason ?? '')
    usingCodex.current = false
  }, [selection.account, blocked])
  async function generate(edited?: Design, repair = false, resume = false) {
    if (
      !ctx ||
      ctx.stale ||
      (!edited && !resume && blocked) ||
      busy ||
      job.current ||
      (layout?.recovery && !resume) ||
      (resume && (layout?.invalid || layout?.saving)) ||
      (!edited && !repair && !resume && (dirtyCode || !request.trim() || request.length > 2400))
    )
      return
    usingCodex.current = !edited && !resume
    const controller = new AbortController()
    job.current = controller
    setPhase(edited || resume ? 'checking' : 'generating')
    setNotice('')
    setError('')
    if (!repair) reject(undefined)
    try {
      if (resume) {
        await ctx.layoutDraft.resume(ctx.project, controller.signal)
        return
      }
      const editPreview = edited || (repair && dirtyCode)
      const { turns, reviewed } = await generateDesign({
        context: editPreview
          ? {
              ...ctx,
              propose: (next, project, signal, review) => ctx.propose(next, project, signal, review, 'code'),
            }
          : ctx,
        request,
        signal: controller.signal,
        phase: setPhase,
        reject,
        auto,
        account: selection.account,
        edited,
        repair: repair ? rejected : undefined,
      })
      reject(undefined)
      const slot = designerBook(scope).slot('layout')
      if (!edited && !controller.signal.aborted && slot.saved?.text === slot.text && !slot.failed)
        clearSubmitted()
      if (turns > 1)
        setNotice(
          (reviewed
            ? 'Local checks and Codex review passed'
            : 'Local checks passed without a final Codex review') +
            ' · ' +
            turns +
            ' Codex turns',
        )
    } catch (e) {
      if (!controller.signal.aborted)
        setError(e instanceof Error ? e.message : 'Could not generate a design.')
    } finally {
      if (job.current === controller) {
        job.current = null
        setPhase(undefined)
      }
    }
  }
  const scope = ctx?.frontend?.draftScope ?? 'coding'
  const [request, write, clearSubmitted] = useDesignerRequest(scope, 'tools')
  const [notice, setNotice] = useState('')
  const editor = useRef<HTMLTextAreaElement>(null)
  useLayoutEffect(() => {
    setPhase(undefined)
    reject(undefined)
    setError('')
    if (prompt) {
      if (prompt.text) designerBook(scope).seed('tools', prompt.text)
      setNotice('')
      editor.current?.focus()
      editor.current?.scrollIntoView({ block: 'nearest' })
    }
  }, [prompt])
  const version = JSON.stringify(ctx?.design)
  useLayoutEffect(() => {
    reject(undefined)
    setError('')
  }, [version, !!ctx?.preview])
  const { patch, rows, skipped } = ui
    ? workspacePrompt(request.length > 2400 ? '' : request, ui.prefs)
    : { patch: {}, rows: [], skipped: [] }
  const changed = rows.filter((r) => r.before !== r.after)
  const canApply = changed.length > 0
  function apply() {
    if (!ui || !canApply) return
    ui.applyAppearance(patch)
    setNotice('Applied ' + changed.map((r) => r.title.toLowerCase()).join(', ') + '.')
    write(skipped.join(', '))
  }
  return (
    <section className="workspace-prompt" aria-label="Customize Relay">
      {ctx?.project && !request && <LegacyPrompt kind="tools" />}
      <div className="layout-request">
        <textarea
          ref={editor}
          rows={2}
          maxLength={2400}
          readOnly={busy}
          aria-label="Describe your workspace"
          value={request}
          placeholder={
            ctx?.design
              ? 'Describe the next change…'
              : ctx?.space === 'content'
                ? 'Build a chart of posts in review by channel…'
                : ctx?.space === 'operations'
                  ? 'Build a report of blocked tasks by owner…'
                  : ctx?.space?.startsWith('custom-')
                    ? 'Describe the tools you want in this workspace…'
                    : 'Build a focus timer with pause, reset and a chart of my sessions…'
          }
          onChange={(e) => {
            write(e.target.value.replace(/^\s*\/ui(?:\s+|$)/i, ''))
            reject(undefined)
            setNotice('')
            setError('')
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing && (e.metaKey || e.ctrlKey)) {
              e.preventDefault()
              if (e.repeat || busy) return
              void generate()
            }
          }}
        />
        <div>
          {selection.multiple ? (
            <DesignAccount selection={selection} disabled={busy} />
          ) : (
            <span>Default Codex</span>
          )}
          {busy ? (
            <button className="btn" type="button" onClick={cancel}>
              Cancel
            </button>
          ) : (
            <button
              type="button"
              className="btn primary"
              title="Generate with Codex (⌘/Ctrl + Enter)"
              disabled={
                blocked ||
                dirtyCode ||
                request.length > 2400 ||
                !request.trim() ||
                !ctx ||
                ctx.stale ||
                layout?.recovery
              }
              onClick={() => void generate()}
            >
              <Sparkles size={14} />
              {ctx?.design ? 'Refine with Codex' : 'Generate with Codex'}
            </button>
          )}
        </div>
      </div>
      {blocked && (
        <p role="status">
          {selection.problem}. Reconnect in Settings or choose another Codex account. You can still preview
          code locally.
        </p>
      )}
      <label className="design-options">
        <input
          type="checkbox"
          disabled={busy}
          checked={auto}
          onChange={(e) => reviewSetting.setText(e.target.checked ? 'on' : 'off')}
        />
        Review and repair with Codex <span>{auto ? 'Up to 3 turns' : '1 turn'}</span>
      </label>
      <p role="status" className="design-privacy">
        {phase
          ? {
              generating: 'Generating your design…',
              checking: 'Testing interactions and layout locally…',
              reviewing: 'Reviewing code and the rendered layout…',
              repairing: 'Repairing the design…',
            }[phase]
          : 'Codex receives the prompt, design code and redacted layout images. Component data stays local.'}
      </p>
      {ctx?.temporary && <p role="status">This design is only saved in memory.</p>}
      {layout?.failed && (
        <p role="alert">Could not save this layout draft. Your changes are still open in this window.</p>
      )}
      {request.length > 2400 && (
        <p role="alert">Shorten the prompt to 2,400 characters to generate a design.</p>
      )}
      {error && <p role="alert">{error}</p>}
      {layout?.recovery && (
        <div aria-label="Unfinished layout" role="region" className="design-saved">
          <p role={layout.stale || layout.invalid ? 'alert' : undefined}>
            {layout.invalid
              ? 'This layout draft could not be read.'
              : layout.stale
                ? 'The installed design changed. Review your draft against the current design before keeping it.'
                : 'You have an unfinished layout draft.'}
          </p>
          {!layout.invalid && (
            <button
              type="button"
              className="btn"
              disabled={busy || layout.saving}
              onClick={() => void generate(undefined, false, true)}
            >
              Resume layout draft
            </button>
          )}
          <button type="button" className="link" disabled={busy || layout.saving} onClick={layout.discard}>
            Discard layout draft
          </button>
        </div>
      )}
      {rejected && !busy && !layout?.recovery && (
        <button
          className="link"
          type="button"
          disabled={blocked || ctx?.stale}
          title="Send the failed design and validation message to Codex"
          onClick={() => void generate(undefined, true)}
        >
          Fix with Codex
        </button>
      )}
      {ctx?.design && <ComponentAccess design={ctx.design} />}
      {!layout?.recovery &&
        (ctx?.preview ? (
          <>
            <DesignReview busy={busy || (dirtyCode && !ctx.stale)} />
            <button type="button" className="link" disabled={busy || dirtyCode} onClick={close}>
              View workspace <ArrowRight size={14} />
            </button>
          </>
        ) : (
          ctx &&
          (ctx.design || ctx.undo) && (
            <div className="design-saved">
              <strong>{ctx.design?.name ?? 'Default design'}</strong>
              {ctx.undo && (
                <button className="link" type="button" disabled={busy || dirtyCode} onClick={ctx.undo}>
                  Undo design
                </button>
              )}
              {ctx.design && (
                <button className="link" type="button" disabled={busy || dirtyCode} onClick={ctx.reset}>
                  Reset design
                </button>
              )}
            </div>
          )
        ))}
      {ctx && !ctx.preview && !layout?.recovery && <DesignHistory busy={busy || dirtyCode} />}
      {dirtyCode && <p role="status">Preview code to test your edits before keeping them.</p>}
      {ctx && !layout?.recovery && codeDesign?.components?.length ? (
        <DesignCode
          key={JSON.stringify([!!ctx.preview, codeDesign.components])}
          design={codeDesign}
          edits={layout?.code?.edits ?? {}}
          onEdit={(edits) => {
            ctx.layoutDraft.edit(codeDesign, edits)
            reject(undefined)
            setError('')
          }}
          busy={busy || ctx.stale}
          preview={(next) => void generate(next)}
        />
      ) : null}
      {!busy && rows.length > 0 && (
        <div className="design-local">
          <div>
            <span>Local settings</span>
            <button type="button" className="btn" disabled={!canApply} onClick={apply}>
              Apply
            </button>
          </div>
          {changed.length > 0 && (
            <ul aria-label="Layout preview">
              {changed.map((row) => (
                <li key={row.key}>
                  <span>{row.title}</span>
                  <s>{row.before}</s>
                  <ArrowRight size={13} />
                  <strong>{row.after}</strong>
                </li>
              ))}
            </ul>
          )}
          <div role="status">
            {skipped.length > 0 && <p>Excluded from local changes · {skipped.join(' · ')}</p>}
            {!!rows.length && !canApply && <p>Already set.</p>}
          </div>
        </div>
      )}
      {notice && <p role="status">{notice}</p>}
      {ui?.undoAppearance && (
        <button
          type="button"
          className="link"
          onClick={() => {
            ui.undoAppearance?.()
            setNotice('Layout change undone.')
          }}
        >
          <RotateCcw size={13} /> Undo layout change
        </button>
      )}
    </section>
  )
}

export function WorkspaceControls({ ui, feed }: { ui: WorkspacePrefs; feed?: boolean }) {
  const { prefs, update } = ui
  return (
    <details className="workspace-controls">
      <summary>Composer, panels and sidebar links</summary>
      {(
        [
          ['interfaceFont', 'Interface font', interfaceFonts],
          ['corners', 'Control corners', corners],
        ] as const
      ).map(([key, title, options]) => (
        <label key={key} className="pref-row">
          {title}
          <select aria-label={title} value={prefs[key]} onChange={(e) => update({ [key]: e.target.value })}>
            {options.map((value) => (
              <option key={value} value={value}>
                {value === 'mono' ? 'Monospace' : value[0].toUpperCase() + value.slice(1)}
              </option>
            ))}
          </select>
        </label>
      ))}
      <label className="pref-row">
        Sidebar position
        <select
          aria-label="Sidebar position"
          value={prefs.sidebarSide}
          onChange={(e) => update({ sidebarSide: e.target.value as Prefs['sidebarSide'] })}
        >
          <option value="left">Left</option>
          <option value="right">Right</option>
        </select>
      </label>
      <label className="pref-row">
        New thread prompt
        <select
          aria-label="New thread prompt"
          value={prefs.composerPosition}
          onChange={(e) => update({ composerPosition: e.target.value as Prefs['composerPosition'] })}
        >
          <option value="top">Top</option>
          <option value="center">Center</option>
          <option value="bottom">Bottom</option>
        </select>
      </label>
      {(
        [
          ['composerTools', 'Expand composer actions'],
          ['mainChat', 'Full-width chat'],
          ['threadSidebar', 'Show threads instead of projects'],
          ['sidebar', 'Desktop sidebar'],
          ['feed', 'Activity panel'],
        ] as const
      ).map(([key, label]) => (
        <label key={key} className="pref-row">
          {label}
          <input
            type="checkbox"
            role="switch"
            aria-label={label}
            checked={key === 'feed' ? (feed ?? prefs.feed !== false) : prefs[key] !== false}
            onChange={(e) => update({ [key]: e.target.checked })}
          />
        </label>
      ))}
      {(
        [
          ['sidebarWidth', 'Sidebar width', 200, 340, 230],
          ['chatWidth', 'Chat width', 360, 690, 430],
        ] as const
      ).map(([key, label, min, max, normal]) => (
        <label key={key} className="pref-row">
          {label}
          <input
            type="range"
            aria-label={label}
            min={min}
            max={max}
            value={prefs[key] ?? normal}
            onChange={(e) => update({ [key]: Number(e.target.value) })}
          />
          <span>{prefs[key] ? prefs[key] + 'px' : 'Auto'}</span>
        </label>
      ))}
      <fieldset>
        <legend>Sidebar links</legend>
        {navigation.map((label) => {
          const id = label.toLowerCase()
          return (
            <label key={id}>
              <input
                type="checkbox"
                checked={!prefs.hiddenNav.includes(id)}
                onChange={(e) =>
                  update({
                    hiddenNav: e.target.checked
                      ? prefs.hiddenNav.filter((item) => item !== id)
                      : [...prefs.hiddenNav, id],
                  })
                }
              />
              {label}
            </label>
          )
        })}
      </fieldset>
    </details>
  )
}
