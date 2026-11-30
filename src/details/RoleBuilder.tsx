import { useRef, useState } from 'react'
import { Check, CodeXml, FileSearch, FlaskConical, Plus } from 'lucide-react'
import { quickRoles, resolveNames } from '../teams/presets.mjs'
import { usePanel } from './context'
import type { RoleDraft } from './RolePicker'
import './role-builder.css'

const shortcuts = [
  { label: 'Code review', Icon: FileSearch, member: quickRoles.reviewer },
  { label: 'Implement', Icon: CodeXml, member: quickRoles.builder },
  { label: 'Write tests', Icon: FlaskConical, member: quickRoles.tester },
]

// These are ordinary editable lines in the final instructions. A customized
// line belongs to the user and must survive toggling the original off.
const checks = [
  ['Security', 'Check input validation, access controls and exposure of sensitive data.'],
  ['Performance', 'Check for repeated work and costly operations on large inputs.'],
  ['Accessibility', 'Check keyboard navigation, focus order and screen reader labels.'],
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
  const lines = draft.instructions.split('\n')
  const additions = lines.filter((line) => checks.some(([, text]) => line === text))
  const starter = shortcuts.find(
    ({ member }) => draft.role === member.role && lines.includes(member.instructions),
  )
  const edited =
    (draft.role && !starter) ||
    lines.some((line) => line.trim() && line !== starter?.member.instructions && !additions.includes(line))

  function choose({ member }: (typeof shortcuts)[number]) {
    const keepName = draft.name.trim() && draft.nameEdited !== false
    apply({
      name: keepName ? draft.name : resolveNames([member], p.workers)[0].name,
      role: member.role,
      instructions: [member.instructions, ...additions].join('\n'),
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
  const area = useRef<HTMLTextAreaElement>(null)
  const lines = value.split('\n')
  return (
    <div className="rd-stack rd-tight">
      <label className="rd-field">
        Custom instructions
        <textarea
          ref={area}
          rows={3}
          aria-label="Custom instructions"
          name="instructions"
          value={value}
          onChange={(e) => change(e.target.value)}
          placeholder="Describe what to do, what to avoid and what to report."
        />
      </label>
      <div className="rd-checks" role="group" aria-label="Optional checks">
        {checks.map(([label, text]) => {
          const active = lines.includes(text)
          return (
            <button
              type="button"
              key={label}
              aria-pressed={active}
              title={text}
              onClick={() => {
                if (active) change(lines.filter((line) => line !== text).join('\n'))
                else {
                  change(value + (value ? '\n' : '') + text)
                  requestAnimationFrame(() => {
                    if (area.current) area.current.scrollTop = area.current.scrollHeight
                  })
                }
              }}
            >
              {active ? <Check size={13} /> : <Plus size={13} />}
              {label}
            </button>
          )
        })}
      </div>
    </div>
  )
}
