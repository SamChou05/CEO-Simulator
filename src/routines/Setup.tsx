import { useEffect, useRef, useState } from 'react'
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
import { RelayChat } from './RelayChat'
import { DesignAccount, useDesignAccount } from '../design/DesignAccount'
import { deskRequest, useSession } from '../desks/data'
import type { CustomId } from '../desks/types'
import type { Navigation } from '../desks/Switcher'
import type { Account } from '../types'
import './setup.css'

type Routine = { name: string; fields: string[]; instructions: string }
type Setup = { proposal?: true; prompt: string; appName?: string; routine?: Routine; space?: CustomId }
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

function isSetup(raw: unknown) {
  const s = raw as Setup
  const r = s?.routine
  return (
    typeof s?.prompt === 'string' &&
    (s.appName === undefined || typeof s.appName === 'string') &&
    (!s.space || (typeof s.space === 'string' && s.space.startsWith('custom-'))) &&
    (!r ||
      (typeof r.name === 'string' &&
        typeof r.instructions === 'string' &&
        Array.isArray(r.fields) &&
        r.fields.length >= 1 &&
        r.fields.length <= 6 &&
        r.fields.every((f) => typeof f === 'string')))
  )
}

export function RoutineSetup({
  startApp,
  sidebar,
  accounts,
  select,
  refreshSnapshot,
  customSpaces,
}: Navigation & {
  sidebar: HTMLElement | null
  accounts?: Account[]
  startApp: (id: CustomId, text: string) => void
}) {
  const selection = useDesignAccount('today', accounts)
  const [setup, write, temporary] = useSession<Setup>('relay:routine-setup', { prompt: '' }, isSetup)
  const { prompt, routine, appName } = setup
  const app = appName !== undefined
  const [error, fail] = useState('')
  const [busy, wait] = useState<'plan' | 'create'>()
  const job = useRef<AbortController | null>(null)
  const first = useRef<HTMLInputElement>(null)
  const editing = !!routine
  const [chat, showChat] = useSession<boolean>(
    'relay:home-chat',
    !app && !editing && !prompt,
    (v) => typeof v === 'boolean',
  )
  const [discarding, discard] = useState(false)
  const pending = !!(routine || prompt || appName)
  const saved = customSpaces?.filter((s) => s.routine) ?? []
  function start(next: Setup) {
    update(next)
    showChat(false)
  }
  useEffect(() => {
    if (!chat && editing) first.current?.focus()
  }, [chat, editing])
  useEffect(() => () => job.current?.abort(), [])
  function update(next: Setup) {
    fail('')
    write(next)
  }
  function change(patch: Partial<Routine>) {
    if (routine) update({ prompt, routine: { ...routine, ...patch } })
  }
  async function submit() {
    if (job.current || (app && (!appName.trim() || !prompt.trim() || prompt.length > 2400))) return
    const controller = new AbortController()
    job.current = controller
    fail('')
    wait(routine || app ? 'create' : 'plan')
    try {
      if (app) {
        const id: CustomId = setup.space ?? `custom-${crypto.randomUUID()}`
        write({ ...setup, space: id })
        const { result } = await deskRequest('/spaces', { id, name: appName.trim() }, controller.signal)
        if (result?.id !== id || !(await refreshSnapshot()))
          throw Error('Could not confirm the workspace. Retry to check.')
        if (controller.signal.aborted) return
        write({ prompt: '' })
        showChat(true)
        startApp(id, prompt)
        return
      }
      if (!routine) {
        const { result } = await deskRequest(
          '/routine-assist',
          { mode: 'plan', prompt, account: selection.account },
          controller.signal,
        )
        if (!controller.signal.aborted) update({ prompt, routine: result })
        return
      }
      const space: CustomId = setup.space ?? `custom-${crypto.randomUUID()}`
      write({ ...setup, space })
      const { result } = await deskRequest(
        '/routines',
        { action: 'create', space, routine },
        controller.signal,
      )
      if (result?.id !== space || !(await refreshSnapshot()))
        throw Error('Could not confirm the workspace. Retry to check.')
      if (controller.signal.aborted) return
      write({ prompt: '' })
      showChat(true)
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
  if (chat)
    return (
      <>
        {pending && (
          <div className="relay-pending">
            <span>{appName || routine?.name || 'Unfinished setup'}</span>
            <button className="btn" onClick={() => showChat(false)}>
              Resume setup
            </button>
            {discarding ? (
              <>
                <button className="btn" onClick={() => discard(false)}>
                  Cancel
                </button>
                <button
                  className="btn"
                  onClick={() => {
                    discard(false)
                    update({ prompt: '' })
                  }}
                >
                  Discard setup
                </button>
              </>
            ) : (
              <button className="link" onClick={() => discard(true)}>
                Discard…
              </button>
            )}
          </div>
        )}
        <RelayChat
          sidebar={sidebar}
          selection={selection}
          review={({ kind, fields, name, instructions }) => {
            if (kind === 'coding') return select('coding')
            if (pending) {
              fail('Resume or discard the unfinished setup before opening another proposal.')
              return
            }
            if (kind === 'routine')
              start({ proposal: true, prompt: '', routine: { name, fields, instructions } })
            if (kind === 'app') start({ proposal: true, prompt: instructions, appName: name })
          }}
          shortcuts={
            <div className="relay-actions">
              <button type="button" disabled={pending} onClick={() => start({ prompt: '' })}>
                <PenLine size={15} />
                {saved.length ? 'New routine' : 'Writing routine'}
              </button>
              <button type="button" disabled={pending} onClick={() => start({ prompt: '', appName: '' })}>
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
            !pending && templates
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
      <button
        type="button"
        className="relay-return"
        disabled={!!busy}
        onClick={() => {
          fail('')
          // Untouched proposals remain in the chat. Edited forms stay resumable.
          if (setup.proposal && !setup.space) write({ prompt: '' })
          showChat(true)
        }}
      >
        <ArrowLeft size={15} />
        Back to chat
      </button>
      <form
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
              <button type="button" className="btn" disabled={!!busy} onClick={() => update({ prompt })}>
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
              <button type="button" disabled={!!busy} aria-pressed={!app} onClick={() => update({ prompt })}>
                Writing routine
              </button>
              <button
                type="button"
                disabled={!!busy}
                aria-pressed={app}
                onClick={() => update({ prompt, appName: appName ?? '' })}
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
                onChange={(e) => update({ prompt: e.target.value, appName })}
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
            {!app && templates}
          </>
        )}
        {error && routine && (
          <div role="alert" className="desk-error">
            {error}
          </div>
        )}
        {temporary && <p role="alert">Setup changes are temporary until you create the workspace.</p>}
      </form>
    </section>
  )
}
