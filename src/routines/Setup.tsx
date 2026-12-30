import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import {
  ArrowRight,
  ArrowUpRight,
  ArrowLeft,
  PanelsTopLeft,
  PenLine,
  BookOpen,
  BriefcaseBusiness,
  GitPullRequest,
  MessagesSquare,
  Plus,
  Sparkles,
  X,
} from 'lucide-react'
import { saveDesignerRequest } from '../frontends/designerBook'
import type { WorkspaceDraft } from './workspaceDrafts'
import { RelayChat } from './RelayChat'
import type { ChatConnection } from './ChatConnection'
import { DesignAccount, useDesignAccount } from '../design/DesignAccount'
import { deskRequest } from '../desks/data'
import type { CustomId } from '../desks/types'
import type { Navigation } from '../desks/Switcher'
import type { Account } from '../types'
import { useSetupBook } from './setupBook'
import type { Routine, Setup } from './setupStore'
import './setup.css'

const starters = [
  {
    icon: BriefcaseBusiness,
    note: 'Turn project notes into a weekly email.',
    plan: {
      name: 'Client update',
      fields: ['Client and project', 'Progress this week', 'Decisions needed', 'Next steps'],
      instructions:
        'Write a concise weekly email in plain language. Start with the most important outcome. Separate progress, decisions for the client and next steps. Include owners and dates only when supplied.',
    },
  },
  {
    icon: MessagesSquare,
    note: 'Capture decisions and who owns each action.',
    plan: {
      name: 'Meeting follow-up',
      fields: ['Meeting and attendees', 'Notes', 'Open questions'],
      instructions:
        'Write a recap for attendees. Separate confirmed decisions from proposals. List each action with its owner and deadline, marking any missing details as unassigned. Close with open questions.',
    },
  },
  {
    icon: BookOpen,
    note: 'Compare sources and surface open questions.',
    plan: {
      name: 'Research brief',
      fields: ['Research question', 'Source excerpts and links', 'Audience'],
      instructions:
        'Answer the question for the intended audience. Attribute each finding to a supplied source. Highlight disagreements, gaps in the evidence and what to investigate next.',
    },
  },
  {
    icon: GitPullRequest,
    note: 'Explain what shipped and who needs to act.',
    plan: {
      name: 'Release notes',
      fields: ['Version and audience', 'Changes shipped', 'Upgrade steps', 'Known issues'],
      instructions:
        'Write concise release notes for the stated audience. Group related changes by user impact. Preserve version numbers, commands and issue references exactly. Highlight breaking changes and upgrade steps first. Mention known issues and workarounds only when supplied. Never invent a fix, test result or release date.',
    },
  },
]

export function RoutineSetup({
  openConnection,
  connection,
  startApp,
  visible,
  openWorkspaceDraft,
  sidebar,
  accounts,
  select,
  refreshSnapshot,
  customSpaces,
}: Navigation & {
  sidebar: HTMLElement | null
  openConnection: () => void
  connection?: ChatConnection
  visible: boolean
  openWorkspaceDraft: (draft: WorkspaceDraft) => void
  accounts?: Account[]
  startApp: (id: CustomId, text: string) => void
}) {
  const selection = useDesignAccount('today', accounts)
  const book = useSetupBook()
  const { editor, write } = book
  const setup: Setup = editor?.row.setup ?? { prompt: '' }
  const [describing, describe] = useState(false)
  const { prompt, appName } = setup
  const routine = describing ? undefined : setup.routine
  const app = appName !== undefined
  const [error, fail] = useState('')
  const [busy, wait] = useState<'plan' | 'create'>()
  const job = useRef<AbortController | null>(null)
  const first = useRef<HTMLInputElement>(null)
  const description = useRef<HTMLTextAreaElement>(null)
  const focusAfterSetup = useRef(false)
  const editing = !!routine
  const chat = !editor
  const [discarding, discard] = useState(false)
  const [removing, setRemoving] = useState(false)
  const saved = customSpaces?.filter((s) => s.routine) ?? []
  function start(next: Setup) {
    fail('')
    discard(false)
    describe(false)
    if (editor && !setup.routine && !app) update(next)
    else book.start(next)
  }
  // Open a setup ready for typing. A save, a changed draft ID or a background
  // workspace becoming visible must never move the user's insertion point.
  useLayoutEffect(() => {
    if (chat || !visible || document.querySelector('dialog[open]')) return
    const field = editing || (app && !first.current?.value) ? first.current : description.current
    if (!field) return
    field.focus()
    field.setSelectionRange(field.value.length, field.value.length)
  }, [chat, editing, app])
  useEffect(() => () => job.current?.abort(), [])
  function update(next: Setup) {
    fail('')
    discard(false)
    write(next)
  }
  function change(patch: Partial<Routine>) {
    if (routine) update({ prompt, routine: { ...routine, ...patch } })
  }
  async function leave(remove: boolean) {
    if (busy || removing) return
    discard(false)
    fail('')
    focusAfterSetup.current = true
    if (!remove) return book.close()
    setRemoving(true)
    try {
      if (!(await book.remove())) {
        focusAfterSetup.current = false
        fail('This setup changed in another window. Return to chat to see the latest version.')
      }
    } catch {
      focusAfterSetup.current = false
      fail('Could not remove this setup. Your work is still here. Try again.')
    } finally {
      setRemoving(false)
    }
  }
  async function submit() {
    if (job.current || removing || (app && (!appName.trim() || !prompt.trim() || prompt.length > 2400)))
      return
    const controller = new AbortController()
    job.current = controller
    discard(false)
    fail('')
    wait(routine || app ? 'create' : 'plan')
    try {
      if (app) {
        const id: CustomId = setup.space ?? `custom-${crypto.randomUUID()}`
        await write({ ...setup, space: id })
        if (controller.signal.aborted) return
        const { result } = await deskRequest('/spaces', { id, name: appName.trim() }, controller.signal)
        if (result?.id !== id || !(await refreshSnapshot()))
          throw Error('Could not confirm the workspace. Retry to check.')
        if (controller.signal.aborted) return
        const savedRequest = await saveDesignerRequest(id, prompt)
        if (controller.signal.aborted) return
        if (savedRequest) await book.remove(true)
        else book.close()
        if (controller.signal.aborted) return
        startApp(id, prompt)
        return
      }
      if (!routine) {
        const { result } = await deskRequest(
          '/routine-assist',
          { mode: 'plan', prompt, account: selection.account },
          controller.signal,
          'today',
        )
        if (!controller.signal.aborted) start({ prompt, routine: result })
        return
      }
      const space: CustomId = setup.space ?? `custom-${crypto.randomUUID()}`
      await write({ ...setup, space })
      if (controller.signal.aborted) return
      const { result } = await deskRequest(
        '/routines',
        { action: 'create', space, routine },
        controller.signal,
      )
      if (result?.id !== space || !(await refreshSnapshot()))
        throw Error('Could not confirm the workspace. Retry to check.')
      if (controller.signal.aborted) return
      await book.remove(true)
      if (controller.signal.aborted) return
      select(space)
    } catch (e) {
      if (!controller.signal.aborted) fail(e instanceof Error ? e.message : 'Please try again.')
    } finally {
      if (job.current === controller) {
        job.current = null
        wait(undefined)
      }
    }
  }
  const incomplete =
    routine && (!routine.name.trim() || !routine.instructions.trim() || routine.fields.some((f) => !f.trim()))
  const duplicate =
    routine && new Set(routine.fields.map((f) => f.trim().toLowerCase())).size < routine.fields.length
  const templates = (
    <>
      <div className="routine-local">
        <strong>Start without AI</strong>
        <button
          type="button"
          className="link"
          disabled={!!busy}
          onClick={() =>
            start({
              prompt,
              routine: {
                name: '',
                fields: ['Notes'],
                instructions: prompt.length <= 2000 ? prompt : '',
              },
            })
          }
        >
          Start from scratch
        </button>
      </div>
      <div className="routine-starters">
        {starters.map(({ icon: Icon, note, plan }) => (
          <button
            type="button"
            key={plan.name}
            disabled={!!busy}
            onClick={() => start({ prompt, routine: plan })}
          >
            <Icon size={19} />
            <strong>{plan.name}</strong>
            <span>{note}</span>
          </button>
        ))}
      </div>
    </>
  )
  if (!book.ready) return <p role="status">Opening drafts…</p>
  if (chat)
    return (
      <>
        {book.unavailable && (
          <div role="alert" className="desk-error">
            Couldn’t load saved setups.{' '}
            <button type="button" className="link" onClick={book.refresh}>
              Retry
            </button>
          </div>
        )}
        {book.temporary && (
          <div role="alert" className="desk-error">
            Some setup edits are only in this tab. Open Drafts to retry saving.
          </div>
        )}
        <RelayChat
          openConnection={openConnection}
          connection={connection}
          focusAfterSetup={focusAfterSetup}
          visible={visible}
          customSpaces={customSpaces}
          openWorkspaceDraft={openWorkspaceDraft}
          setups={book.drafts}
          recentSetup={book.recent}
          openSetup={(id) => {
            fail('')
            discard(false)
            describe(false)
            book.open(id)
          }}
          sidebar={sidebar}
          selection={selection}
          review={({ kind, fields, name, instructions }) => {
            if (kind === 'coding') return select('coding')
            if (kind === 'routine')
              start({ proposal: true, prompt: '', routine: { name, fields, instructions } })
            if (kind === 'app') start({ proposal: true, prompt: instructions, appName: name })
          }}
          shortcuts={
            <div className="relay-actions">
              <button type="button" onClick={() => start({ prompt: '' })}>
                <PenLine size={15} />
                {saved.length ? 'New routine' : 'Writing routine'}
              </button>
              <button type="button" onClick={() => start({ prompt: '', appName: '' })}>
                <PanelsTopLeft size={15} />
                Custom app
              </button>
              <button type="button" onClick={() => select('coding')}>
                <GitPullRequest size={15} />
                Software project <ArrowUpRight size={12} />
              </button>
            </div>
          }
        >
          {saved.length ? (
            <section className="routine-library" aria-label="Saved routines">
              <h3>My routines</h3>
              <div className="desk-agenda">
                {saved.map((s) => (
                  <button type="button" key={s.id} onClick={() => select(s.id)}>
                    <span>
                      <strong>{s.name}</strong>
                    </span>
                    <ArrowRight size={16} />
                  </button>
                ))}
              </div>
            </section>
          ) : (
            templates
          )}
        </RelayChat>
        {error && (
          <div role="alert" className="desk-error">
            {error}
          </div>
        )}
      </>
    )
  return (
    <section className="routine-start" aria-label="Personal workspace setup">
      <div className="setup-nav">
        <button
          type="button"
          className="relay-return"
          disabled={!!busy || removing}
          onClick={() =>
            void leave(!!setup.proposal && !setup.space && !editor.stale && !editor.temporary && !error)
          }
        >
          <ArrowLeft size={15} />
          Back to chat
        </button>
        {!!editor.row.updated && (
          <>
            <span role="status">
              {editor.saving
                ? 'Saving…'
                : editor.temporary
                  ? 'Only in this tab'
                  : editor.stale
                    ? 'Changed elsewhere'
                    : 'Saved on this device'}
            </span>
            <button
              type="button"
              className="link"
              disabled={!!busy || removing}
              onClick={() => discard(true)}
            >
              Discard…
            </button>
          </>
        )}
      </div>
      {discarding && (
        <div className="setup-discard">
          <span>Discard this unfinished setup?</span>
          <button type="button" className="btn" onClick={() => discard(false)}>
            Cancel
          </button>
          <button type="button" className="btn" onClick={() => void leave(true)}>
            Discard setup
          </button>
        </div>
      )}
      {editor.stale && !error && (
        <p role="status">Another window changed or removed this setup. Editing here keeps a separate copy.</p>
      )}
      {editor.conflict && !editor.stale && !error && (
        <p role="status">Another window changed this setup. Your edits are in a separate copy.</p>
      )}
      {editor.temporary && (
        <div className="desk-error" role="alert">
          Couldn’t save this setup. Copy your changes before leaving.{' '}
          <button type="button" className="link" onClick={book.retry}>
            Retry save
          </button>
        </div>
      )}
      <form
        inert={removing}
        onSubmit={(e) => {
          e.preventDefault()
          void submit()
        }}
      >
        <h2>{routine ? 'Make it yours' : 'What should Relay build for you?'}</h2>
        {routine ? (
          <>
            <p>
              Adjust the questions you’ll answer each time. Your workspace and saved results stay on this
              computer.
            </p>
            <fieldset disabled={!!busy}>
              <label>
                Workspace name
                <input
                  ref={first}
                  required
                  maxLength={48}
                  value={routine.name}
                  onChange={(e) => change({ name: e.target.value })}
                />
              </label>
              <div className="routine-questions">
                <strong>What you’ll fill in</strong>
                {routine.fields.map((field, i) => (
                  <div key={i}>
                    <input
                      aria-label={'Field ' + (i + 1)}
                      placeholder="Field name"
                      value={field}
                      required
                      maxLength={60}
                      onChange={(e) =>
                        change({ fields: routine.fields.map((f, j) => (i === j ? e.target.value : f)) })
                      }
                    />
                    <button
                      type="button"
                      className="icon-btn"
                      aria-label={'Remove field ' + (i + 1)}
                      disabled={routine.fields.length === 1}
                      onClick={() => change({ fields: routine.fields.filter((_, j) => i !== j) })}
                    >
                      <X size={15} />
                    </button>
                  </div>
                ))}
                {routine.fields.length < 6 && (
                  <button
                    type="button"
                    className="link"
                    onClick={() => change({ fields: [...routine.fields, ''] })}
                  >
                    + Add field
                  </button>
                )}
                {duplicate && <span role="alert">Give each field a different name.</span>}
              </div>
              <label>
                Draft instructions
                <textarea
                  rows={4}
                  maxLength={2000}
                  required
                  value={routine.instructions}
                  onChange={(e) => change({ instructions: e.target.value })}
                />
              </label>
            </fieldset>
            <div className="routine-bar">
              <button
                type="button"
                className="btn"
                disabled={!!busy}
                onClick={() => {
                  fail('')
                  discard(false)
                  describe(true)
                }}
              >
                Back
              </button>
              <button className="btn primary" disabled={!!busy || incomplete || duplicate}>
                {busy ? 'Creating…' : 'Create workspace'}
                <ArrowRight size={16} />
              </button>
            </div>
          </>
        ) : (
          <>
            <div className="front-mode setup-choices" role="group" aria-label="Workspace type">
              <button
                type="button"
                disabled={!!busy}
                aria-pressed={!app}
                onClick={() => {
                  if (app) start({ prompt })
                }}
              >
                Writing routine
              </button>
              <button
                type="button"
                disabled={!!busy}
                aria-pressed={app}
                onClick={() => {
                  if (!app) start({ prompt, appName: '' })
                }}
              >
                Custom app
              </button>
              <button
                className="setup-coding"
                type="button"
                disabled={!!busy}
                onClick={() => select('coding')}
              >
                Software project <ArrowUpRight size={14} />
              </button>
            </div>
            {app ? (
              <>
                <p>
                  Describe a dashboard, tracker or tool. Review your request in the new workspace before
                  sending it to Codex.
                </p>
                <label className="setup-title">
                  App name
                  <input
                    ref={first}
                    maxLength={48}
                    required
                    readOnly={!!busy}
                    placeholder="Event planner"
                    value={appName}
                    onChange={(e) => update({ appName: e.target.value, prompt })}
                  />
                </label>
              </>
            ) : (
              <p>
                Describe a task once. Get a reusable workspace with your own fields, writing instructions and
                history.
              </p>
            )}
            <div className="routine-prompt">
              <textarea
                ref={description}
                aria-label={app ? 'Describe your app' : 'Describe your routine'}
                value={prompt}
                readOnly={!!busy}
                maxLength={app ? 2400 : 4000}
                rows={3}
                placeholder={
                  app
                    ? 'Build an event planner with a guest list, an RSVP chart and a button to save changes.'
                    : 'I manage several clients. Every Friday I turn notes and deadlines into a short update for each one.'
                }
                onChange={(e) => update({ prompt: e.target.value, appName, routine: setup.routine })}
              />
              <div className="routine-bar">
                {app ? (
                  <>
                    <small>
                      {prompt.length > 2400
                        ? 'Shorten your request to 2,400 characters.'
                        : 'Creates a workspace and opens your request for review.'}
                    </small>
                    <button
                      className="btn primary"
                      disabled={!!busy || !appName.trim() || !prompt.trim() || prompt.length > 2400}
                    >
                      Continue to designer <ArrowRight size={16} />
                    </button>
                  </>
                ) : (
                  <>
                    <small>Only this description goes to Codex.</small>
                    <DesignAccount selection={selection} disabled={!!busy} />
                    {busy ? (
                      <button type="button" className="btn" onClick={() => job.current?.abort()}>
                        Cancel
                      </button>
                    ) : (
                      <button className="btn primary" disabled={!prompt.trim()}>
                        <Sparkles size={16} />
                        Suggest a setup
                      </button>
                    )}
                  </>
                )}
              </div>
            </div>
            {busy && <p role="status">Preparing your workspace…</p>}
            {error && (
              <div role="alert" className="desk-error">
                {error}
              </div>
            )}
            {setup.routine && (
              <div className="setup-return">
                <button
                  type="button"
                  className="btn"
                  disabled={!!busy}
                  onClick={() => {
                    fail('')
                    discard(false)
                    describe(false)
                  }}
                >
                  Return to fields
                </button>
                <span>Choosing a new setup keeps these fields in Drafts.</span>
              </div>
            )}
            {!app && templates}
          </>
        )}
        {error && routine && (
          <div role="alert" className="desk-error">
            {error}
          </div>
        )}
      </form>
    </section>
  )
}
