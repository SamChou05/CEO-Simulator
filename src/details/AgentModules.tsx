import { useState } from 'react'
import { ArrowLeft, Blocks, Check, ChevronRight, Plus } from 'lucide-react'
import {
  defaultModules,
  moduleIssue,
  optionalTools,
  type AgentSkill,
  type AgentModules,
} from '../../server/agent-modules.mjs'
import { readLocalText, useLocalText } from '../localDrafts'
import { addVersion, readSkills, sameSkill, skillKey, skillLibrary } from '../teams/agentSkills'
import { ModuleSummary } from '../teams/ModuleSummary'
import { usePanel } from './context'
import './agent-modules.css'

type Props = { value?: AgentModules; change?: (modules: AgentModules) => void; revision?: string }

export function ModuleButton({ value, change, revision, open }: Props & { open: () => void }) {
  const { busy } = usePanel()
  const current = value ?? defaultModules()
  const description = [
    current.skills.map((s) => s.name + ' v' + s.version).join(', '),
    current.sandbox === 'no-checkout'
      ? 'No checkout'
      : current.sandbox === 'read-only'
        ? 'Read-only'
        : 'Workspace write',
    current.tools.length + (current.tools.length === 1 ? ' tool' : ' tools'),
  ]
    .filter(Boolean)
    .join(' · ')
  return (
    <button
      type="button"
      className="rd-modules-open"
      aria-label={change ? 'Skills & tools' : 'Pinned modules'}
      disabled={busy}
      onClick={open}
      title={description}
    >
      <Blocks size={16} />
      <span className="rd-fill">
        <strong>
          {change ? 'Skills & tools' : 'Pinned modules'}
          {revision ? ' · ' + revision.slice(0, 8) : ''}
        </strong>
        <span className="rd-muted rd-ellipsis">{description}</span>
      </span>
      <ChevronRight size={15} />
    </button>
  )
}

export function ModulesPanel({ value, change, revision, back }: Props & { back: () => void }) {
  const { p } = usePanel()
  const key = 'relay:skills:v1' + (p.demo ? ':demo' : '')
  const store = useLocalText(key)
  const [current, setCurrent] = useState(value ?? defaultModules)
  // Keep imported snapshots available when unchecking or trying a local version.
  const [choices, setChoices] = useState(
    () => new Map(current.skills.map((skill) => [skillKey(skill), skill])),
  )
  const [editor, edit] = useState<{ name: string; instructions: string; previous?: AgentSkill }>()
  const [error, setError] = useState('')
  const [saving, setSaving] = useState(false)
  const [preview, show] = useState<string>()
  let local: AgentSkill[] = []
  let problem = ''
  try {
    local = readSkills(store.text)
  } catch (e) {
    problem = (e as Error).message
  }
  const library = skillLibrary(local)
  // Keep user-created and imported skills above the built-in examples.
  const groups = new Map<string, AgentSkill[]>()
  for (const skill of [...local, ...(value?.skills ?? [])]) {
    groups.set(skillKey(skill), [])
  }
  for (const skill of [...library, ...(value?.skills ?? []), ...choices.values()]) {
    const group = groups.get(skillKey(skill)) ?? []
    if (!group.some((s) => sameSkill(s, skill))) group.push(skill)
    groups.set(skillKey(skill), group)
  }
  function select(skill: AgentSkill, enabled: boolean) {
    setChoices(new Map(choices).set(skillKey(skill), skill))
    const skills = current.skills.filter((s) => skillKey(s) !== skillKey(skill))
    if (enabled) skills.push(skill)
    setCurrent({ ...current, skills })
  }
  async function saveSkill() {
    if (!editor || saving) return
    setSaving(true)
    try {
      const save = () => {
        const latest = readSkills(readLocalText(key))
        const skill = addVersion(latest, editor.name, editor.instructions, editor.previous)
        store.setText(JSON.stringify([...latest, skill]))
        return skill
      }
      const skill = navigator.locks ? await navigator.locks.request(key, save) : save()
      select(skill, true)
      show(skillKey(skill))
      edit(undefined)
      setError('')
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setSaving(false)
    }
  }
  const issue = moduleIssue(current)
  function cancel() {
    if (saving) return
    if (editor) {
      edit(undefined)
      setError('')
    } else back()
  }
  return (
    <div
      className="rd-form rd-modules"
      onKeyDown={(e) => {
        if (e.key === 'Escape' && !e.nativeEvent.isComposing) {
          e.preventDefault()
          cancel()
        }
      }}
    >
      <div className="rd-head">
        <div className="rd-symbol">
          <Blocks size={18} />
        </div>
        <div className="rd-fill">
          <h2>
            {editor
              ? editor.previous
                ? 'New skill version'
                : 'New skill'
              : change
                ? 'Skills & tools'
                : 'Pinned modules'}
          </h2>
          <p className="rd-muted">
            {revision ? 'Saved revision · ' + revision.slice(0, 12) : 'Codex · ' + p.name}
          </p>
        </div>
      </div>
      <div className="rd-body">
        {!change ? (
          <>
            <ModuleSummary modules={value} />
            <p className="rd-muted">
              This thread keeps these skills, tools and sandbox. Save a role preset to customize them on a new
              agent.
            </p>
          </>
        ) : editor ? (
          <>
            <label className="rd-field">
              Skill name
              <input
                autoFocus={!editor.previous}
                maxLength={64}
                value={editor.name}
                readOnly={!!editor.previous}
                onChange={(e) => edit({ ...editor, name: e.target.value })}
                placeholder="e.g. Check sources"
              />
            </label>
            <label className="rd-field">
              Skill instructions
              <textarea
                autoFocus={!!editor.previous}
                aria-label="Skill instructions"
                rows={7}
                maxLength={8000}
                value={editor.instructions}
                onChange={(e) => edit({ ...editor, instructions: e.target.value })}
                placeholder="Cite a source for each claim. Flag conflicting evidence and list questions that still need an answer."
              />
            </label>
            <p className="rd-muted">
              Saves v{(editor.previous?.version ?? 0) + 1} in this browser and attaches it to this draft.
              Existing agents and saved roles keep their versions.
            </p>
          </>
        ) : (
          <>
            <section className="rd-stack rd-tight">
              <div className="rd-inline rd-space">
                <h3>Skills</h3>
                <button
                  type="button"
                  autoFocus
                  className="rd-link"
                  disabled={!!problem}
                  onClick={() => edit({ name: '', instructions: '' })}
                >
                  <Plus size={14} />
                  New skill
                </button>
              </div>
              <p className="rd-muted">
                Write your own reusable instructions or select skills to use on every assignment.
              </p>
              {Array.from(groups, ([id, versions]) => {
                const selected = current.skills.find((s) => skillKey(s) === id)
                const latest = library.filter((s) => skillKey(s) === id).at(-1)
                const skill = selected ?? choices.get(id) ?? latest ?? versions[0]
                const expanded = preview === id
                return (
                  <div className="rd-skill-row" key={id}>
                    <div className="rd-inline">
                      <label className="rd-check rd-fill">
                        <input
                          type="checkbox"
                          aria-label={skill.name}
                          checked={!!selected}
                          onChange={(e) => select(skill, e.target.checked)}
                        />
                        <strong>{skill.name}</strong>
                      </label>
                      {versions.length > 1 ? (
                        <select
                          aria-label={'Version of ' + skill.name}
                          value={versions.findIndex((s) => sameSkill(skill, s))}
                          onChange={(e) => {
                            select(versions[Number(e.target.value)], true)
                            show(id)
                          }}
                        >
                          {versions.map((s, i) => (
                            <option key={i} value={i}>
                              v{s.version}
                              {library.includes(s) ? '' : ' · file'}
                            </option>
                          ))}
                        </select>
                      ) : (
                        <span className="rd-muted">v{skill.version}</span>
                      )}
                      <button
                        type="button"
                        className="rd-icon"
                        aria-label={'Inspect ' + skill.name}
                        aria-expanded={expanded}
                        onClick={() => show(expanded ? undefined : id)}
                      >
                        <ChevronRight size={16} />
                      </button>
                    </div>
                    {expanded && (
                      <div className="rd-stack rd-tight">
                        <p className="rd-copy">{skill.instructions}</p>
                        <div className="rd-inline rd-wrap">
                          {latest && sameSkill(latest, skill) && (
                            <button
                              type="button"
                              className="rd-link"
                              onClick={() => edit({ ...latest, previous: latest })}
                            >
                              New version
                            </button>
                          )}
                          <button
                            type="button"
                            className="rd-link"
                            onClick={() =>
                              edit({ name: latest ? '' : skill.name, instructions: skill.instructions })
                            }
                          >
                            Save as new skill
                          </button>
                        </div>
                      </div>
                    )}
                  </div>
                )
              })}
            </section>
            <section className="rd-stack rd-tight">
              <h3>Optional Relay tools</h3>
              {Object.entries(optionalTools).map(([tool, label]) => (
                <label key={tool} className="rd-check">
                  <input
                    type="checkbox"
                    checked={current.tools.includes(tool)}
                    onChange={(e) => {
                      const tools = e.target.checked
                        ? [...current.tools, tool]
                        : current.tools.filter((t) => t !== tool)
                      setCurrent({ ...current, tools })
                    }}
                  />
                  {label}
                </label>
              ))}
              <p className="rd-muted">
                Roster, messaging, decisions and lead permissions follow project rules.
              </p>
            </section>
            {current.sandbox === 'no-checkout' ? (
              <p className="rd-muted">
                No checkout or shell.{' '}
                {current.tools.includes('web_search') ? 'Hosted web search enabled.' : 'Web search is off.'}
              </p>
            ) : (
              <label className="rd-field">
                Codex sandbox
                <select
                  aria-label="Codex sandbox"
                  value={current.sandbox}
                  onChange={(e) =>
                    setCurrent({
                      ...current,
                      sandbox: e.target.value === 'read-only' ? 'read-only' : 'workspace-write',
                    })
                  }
                >
                  <option value="workspace-write">Workspace write · ask for approvals</option>
                  <option value="read-only">Read-only · no network or escalation</option>
                </select>
                <span className="rd-muted">
                  {p.demo
                    ? 'Simulated in demo.'
                    : 'The sandbox applies to Codex commands. Relay tools are separate.'}{' '}
                  These settings stay with the thread.
                </span>
              </label>
            )}
          </>
        )}
        {store.temporary && (
          <p className="rd-warn">Skills saved in this tab only. Export the draft before reloading.</p>
        )}
      </div>
      {(error || problem || issue) && (
        <div role="alert" className="rd-alert">
          {error || problem || issue}
        </div>
      )}
      <div className="rd-foot">
        <button className="rd-btn" disabled={saving} onClick={cancel}>
          <ArrowLeft size={14} />
          {editor ? 'Back' : 'Back to draft'}
        </button>
        <span className="rd-fill" />
        {change &&
          (editor ? (
            <button
              className="rd-primary"
              disabled={saving || !editor.name.trim() || !editor.instructions.trim()}
              onClick={saveSkill}
            >
              Save skill
            </button>
          ) : (
            <button className="rd-primary" disabled={!!issue} onClick={() => change(current)}>
              <Check size={14} />
              Apply modules
            </button>
          ))}
      </div>
    </div>
  )
}
