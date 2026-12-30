import { ModuleSummary } from '../teams/ModuleSummary'
import { useLayoutEffect, useMemo, useRef, useState } from 'react'
import { BookmarkPlus, Check, UserRoundPlus } from 'lucide-react'
import { Avatar } from '../Avatar'
import { useLocalText } from '../localDrafts'
import { commitLibrary } from '../teams/library.mjs'
import {
  readPresets,
  roleFields,
  starters,
  uniqueName,
  validatePreset,
  type Preset,
} from '../teams/presets.mjs'
import { usePanel } from './context'
import { submit } from './Panel'
import type { Profile } from './ProfileChanges'

export function SaveRolePreset({
  draft,
  creating,
  blocked,
  back,
}: {
  draft: Profile & { isolated: boolean }
  creating: boolean
  blocked: boolean
  back: () => void
}) {
  const { p, open } = usePanel()
  const key = p.demo ? 'relay:teams:v1:demo' : 'relay:teams:v1'
  const store = useLocalText(key)
  const library = useMemo(() => [...readPresets(store.text), ...starters], [store.text])
  const [id] = useState(() => crypto.randomUUID())
  const [name, setName] = useState(() =>
    uniqueName(
      draft.name.trim() ? draft.name.trim() + ' role' : '',
      library.map((item) => item.name),
    ),
  )
  const [saved, setSaved] = useState<Preset>()
  const [writing, setWriting] = useState(false)
  const [error, setError] = useState('')
  const returnButton = useRef<HTMLButtonElement>(null)
  useLayoutEffect(() => {
    if (saved) returnButton.current?.focus({ preventScroll: true })
  }, [saved])
  // Preserve portable preferences only. A future team chooses its own lead
  // and checkout, even when this agent owns an isolated worktree.
  const role = roleFields({ ...draft, lead: false, ...(p.demo && { model: '', effort: '' }) }, null)
  const preset: Preset = { id, kind: 'role', name: name.trim(), members: [role] }
  const problem = blocked
    ? 'This agent changed. Return to the draft and review it first.'
    : validatePreset(preset, library)
  async function save() {
    if (problem || writing || saved) return
    setWriting(true)
    setError('')
    try {
      await commitLibrary(key, store, undefined, preset)
      setSaved(preset)
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setWriting(false)
    }
  }
  return (
    <>
      <div className="rd-head">
        <div className="rd-symbol">
          <BookmarkPlus size={18} />
        </div>
        <div className="rd-fill">
          <h2>{saved ? 'Role preset saved' : 'Save role preset'}</h2>
          <div className="rd-muted">{p.demo ? 'Demo library' : 'Across projects'} · This browser</div>
        </div>
      </div>
      <form
        className="rd-form rd-role-picker"
        onSubmit={submit(save)}
        onKeyDown={(e) => {
          if (e.key === 'Escape' && !e.nativeEvent.isComposing) {
            e.preventDefault()
            if (!writing) back()
          }
        }}
      >
        <div className="rd-body">
          {saved ? (
            <p role="status" className="rd-box rd-success">
              “{saved.name}” is ready in Add agent and Team templates.
            </p>
          ) : (
            <label className="rd-field">
              Preset name
              <input
                autoFocus
                required
                autoComplete="off"
                value={name}
                disabled={writing}
                onChange={(e) => {
                  setName(e.target.value)
                  setError('')
                }}
              />
            </label>
          )}
          {!saved && (problem || error) && (
            <p className="rd-warn" role="alert">
              {problem || error}
            </p>
          )}
          {creating ? (
            <p>
              Saving this preset keeps your draft open. Choose <strong>Create agent</strong> when you’re
              ready.
            </p>
          ) : (
            <p>
              The preset includes your edits. To update this agent, return and choose{' '}
              <strong>Save changes</strong>.
            </p>
          )}
          <section className="rd-box" aria-label="Preset contents">
            <div className="rd-inline">
              <Avatar skin={role.skin} size={33} model={role.model} effort={role.effort} />
              <div>
                <strong>{role.name}</strong>
                <p>{role.role}</p>
              </div>
            </div>
            {!p.demo && (
              <dl>
                <dt>Model</dt>
                <dd>{role.model || 'Default'}</dd>
                <dt>Reasoning</dt>
                <dd>{role.effort || 'Default'}</dd>
              </dl>
            )}
            <div>
              <div className="rd-name">Custom instructions</div>
              <p className="rd-copy">{role.instructions || 'None'}</p>
            </div>
            <ModuleSummary modules={role.modules} />
          </section>
          <div className="rd-stack rd-tight">
            <p className="rd-muted">
              The preset excludes account, checkout, chat, team permissions and rules.
            </p>
            {store.temporary && (
              <p className="rd-warn" role="status">
                Changes last only until this tab reloads.
              </p>
            )}
          </div>
        </div>
        <div className="rd-foot">
          <button ref={returnButton} type="button" className="rd-btn" disabled={writing} onClick={back}>
            {creating ? 'Back to draft' : 'Back to edits'}
          </button>
          <span className="rd-fill" />
          {saved ? (
            !creating && (
              <button
                type="button"
                className="rd-primary"
                aria-label="New agent from preset"
                onClick={() => {
                  back()
                  open({ kind: 'worker', rolePreset: saved })
                }}
              >
                <UserRoundPlus size={15} /> New agent…
              </button>
            )
          ) : (
            <button type="submit" className="rd-primary" disabled={!!problem || writing}>
              <Check size={15} /> Save preset
            </button>
          )}
        </div>
      </form>
    </>
  )
}
