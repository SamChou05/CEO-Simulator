import { useState } from 'react'
import { CodeXml, FileSearch, FlaskConical } from 'lucide-react'
import { quickRoles, resolveNames } from '../teams/presets.mjs'
import { usePanel } from './context'
import type { RoleDraft } from './RolePicker'
import './role-builder.css'

const shortcuts = [
  { label: 'Code review', Icon: FileSearch, member: quickRoles.reviewer },
  { label: 'Implement', Icon: CodeXml, member: quickRoles.builder },
  { label: 'Write tests', Icon: FlaskConical, member: quickRoles.tester },
]

export function RoleShortcuts({
  draft,
  apply,
}: {
  draft: RoleDraft & { nameEdited?: boolean }
  apply: (values: RoleDraft) => void
}) {
  const { p, busy } = usePanel()
  const [confirm, setConfirm] = useState<(typeof shortcuts)[number]>()
  const starter = shortcuts.find(
    ({ member }) => draft.role === member.role && draft.instructions === member.instructions,
  )
  const edited = !starter && (draft.role.trim() || draft.instructions.trim())
  function choose({ member }: (typeof shortcuts)[number]) {
    const keepName = draft.name.trim() && draft.nameEdited !== false
    apply({
      name: keepName ? draft.name : resolveNames([member], p.workers)[0].name,
      role: member.role,
      instructions: member.instructions,
      modules: draft.modules,
      model: draft.model,
      effort: draft.effort,
    })
    setConfirm(undefined)
  }

  return (
    <>
      <div className="rd-shortcuts" role="group" aria-label="Starter roles">
        {shortcuts.map((item) => (
          <button
            key={item.label}
            className="rd-btn"
            type="button"
            aria-pressed={starter === item}
            disabled={busy}
            title={item.member.instructions}
            onClick={() => {
              if (starter === item) setConfirm(undefined)
              else if (edited) setConfirm(item)
              else choose(item)
            }}
          >
            <item.Icon size={16} />
            {item.label}
          </button>
        ))}
      </div>
      {confirm && (
        <div className="rd-box rd-suggest">
          <p>
            Replace your role and instructions with <strong>{confirm.label}</strong>?
          </p>
          <p className="rd-muted">{confirm.member.instructions}</p>
          <div className="rd-inline">
            <button type="button" className="rd-btn rd-mini" onClick={() => setConfirm(undefined)}>
              Keep edits
            </button>
            <button
              type="button"
              className="rd-primary rd-mini"
              disabled={busy}
              onClick={() => choose(confirm)}
            >
              Replace role
            </button>
          </div>
        </div>
      )}
    </>
  )
}

export function RoleInstructions({ value, change }: { value: string; change: (value: string) => void }) {
  return (
    <div className="rd-stack rd-tight">
      <label className="rd-field">
        Custom instructions
        <textarea
          rows={3}
          aria-label="Custom instructions"
          name="instructions"
          value={value}
          onChange={(e) => change(e.target.value)}
          placeholder="Describe what to do, what to avoid and what to report."
        />
      </label>
    </div>
  )
}
