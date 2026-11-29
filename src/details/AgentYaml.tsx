import { useRef, useState } from 'react'
import { ArrowLeft, Check, Download, FileCode2, Upload } from 'lucide-react'
import { agentYaml, readAgentYaml } from '../teams/agentYaml.mjs'
import { emptyRole, resolveNames } from '../teams/presets.mjs'
import { MAX_TRANSFER_BYTES } from '../teams/transfer.mjs'
import { usePanel } from './context'
import type { RoleDraft } from './RolePicker'

export default function AgentYaml({
  draft,
  apply,
  back,
}: {
  draft: RoleDraft
  apply?: (values: RoleDraft) => void
  back: () => void
}) {
  const { p } = usePanel()
  const [text, setText] = useState(() => agentYaml(draft))
  const [error, setError] = useState('')
  const [reading, setReading] = useState(false)
  const input = useRef<HTMLInputElement>(null)

  async function read(file: File) {
    if (file.size > MAX_TRANSFER_BYTES) return setError('An agent file cannot exceed 512 KiB.')
    setReading(true)
    try {
      const source = new TextDecoder('utf-8', { fatal: true }).decode(await file.arrayBuffer())
      setText(source)
      setError('')
    } catch {
      setError('Could not read the file. Choose a UTF-8 YAML file.')
    } finally {
      setReading(false)
    }
  }

  function useFile(download: boolean) {
    try {
      const role = readAgentYaml(text)
      if (download) {
        const link = document.createElement('a')
        const slug = role.name
          .toLowerCase()
          .replace(/[^a-z0-9]+/g, '-')
          .slice(0, 64)
          .replace(/^-|-$/g, '')
        link.download = (slug || 'relay') + '.agent.yaml'
        link.href = URL.createObjectURL(new Blob([text], { type: 'application/yaml' }))
        link.click()
        setTimeout(() => URL.revokeObjectURL(link.href), 1000)
        setError('')
      } else if (apply) {
        const [{ name }] = resolveNames([{ ...emptyRole(), ...role }], p.workers)
        apply({ ...role, name, ...(p.demo && { model: '', effort: '' }) })
      }
    } catch (e) {
      setError((e as Error).message)
    }
  }

  return (
    <div
      className="rd-form rd-yaml"
      onKeyDown={(e) => {
        if (e.key === 'Escape' && !e.nativeEvent.isComposing) {
          e.preventDefault()
          back()
        }
      }}
    >
      <div className="rd-head">
        <div className="rd-symbol">
          <FileCode2 size={19} />
        </div>
        <div className="rd-fill">
          <h2>Agent YAML</h2>
          <p className="rd-muted">Reusable role and instructions</p>
        </div>
      </div>
      <div className="rd-body">
        <div className="rd-inline rd-wrap">
          {apply && (
            <>
              <input
                hidden
                ref={input}
                type="file"
                accept=".yaml,.yml,application/yaml"
                onChange={(e) => {
                  const file = e.target.files?.[0]
                  e.target.value = ''
                  if (file) read(file)
                }}
              />
              <button className="rd-btn rd-mini" disabled={reading} onClick={() => input.current?.click()}>
                <Upload size={14} /> {reading ? 'Reading…' : 'Open YAML file'}
              </button>
            </>
          )}
          <button className="rd-btn rd-mini" disabled={reading} onClick={() => useFile(true)}>
            <Download size={14} /> Download YAML
          </button>
        </div>
        <label className="rd-field">
          Agent definition
          <textarea
            autoFocus
            aria-label="Agent definition"
            value={text}
            readOnly={!apply || reading}
            spellCheck={false}
            rows={12}
            onChange={(e) => {
              setText(e.target.value)
              setError('')
            }}
          />
        </label>
        {error && (
          <p className="rd-warn" role="alert">
            {error}
          </p>
        )}
        <p className="rd-muted">
          {p.demo
            ? 'Demo agents ignore model and effort.'
            : 'Leave model and effort empty to inherit defaults.'}{' '}
          Account, checkout, team permissions and history stay out of the file. Review instructions for
          private details before sharing.
        </p>
        {apply && (
          <p>
            Applying replaces the name, role, instructions and model settings in this draft. Review them
            before creating the agent.
          </p>
        )}
      </div>
      <div className="rd-foot">
        <button className="rd-btn" onClick={back}>
          <ArrowLeft size={14} />
          Back to draft
        </button>
        <span className="rd-fill" />
        {apply && (
          <button className="rd-primary" disabled={reading} onClick={() => useFile(false)}>
            <Check size={14} />
            Apply YAML
          </button>
        )}
      </div>
    </div>
  )
}
