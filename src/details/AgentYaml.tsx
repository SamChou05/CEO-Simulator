import { useMemo, useRef, useState } from 'react'
import { ArrowLeft, Check, Copy, Download, FileCode2, Upload } from 'lucide-react'
import { defaultModules } from '../../server/agent-modules.mjs'
import { readLocalText, useLocalText } from '../localDrafts'
import { agentYaml, readAgentYaml } from '../teams/agentYaml.mjs'
import { emptyRole, resolveNames } from '../teams/presets.mjs'
import { MAX_TRANSFER_BYTES } from '../teams/transfer.mjs'
import { usePanel } from './context'
import type { RoleDraft } from './RolePicker'

type Version = { name: string; version: number; yaml: string }

function versions(raw: string): Version[] | undefined {
  try {
    const list = JSON.parse(raw || '[]')
    if (
      Array.isArray(list) &&
      list.every(
        (v) =>
          typeof v?.name === 'string' &&
          Number.isSafeInteger(v.version) &&
          v.version > 0 &&
          typeof v.yaml === 'string',
      )
    )
      return list
  } catch {
    /* Keep an unreadable library intact. */
  }
}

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
  const [text, setText] = useState(() => agentYaml({ ...draft, modules: draft.modules ?? defaultModules() }))
  const key = 'relay:agent-versions:v1' + (p.demo ? ':demo' : '')
  const store = useLocalText(key)
  const history = useMemo(() => versions(store.text), [store.text])
  const pinned = history?.findIndex((v) => v.yaml === text) ?? -1
  async function pin() {
    setReading(true)
    try {
      const { name } = readAgentYaml(text)
      const save = () => {
        const list = versions(readLocalText(key))
        if (!list) throw new Error('The version library is unreadable. Download your definition instead.')
        if (list.some((v) => v.yaml === text)) return
        const previous = list.find((v) => v.name.toLowerCase() === name.toLowerCase())
        const version = (previous?.version ?? 0) + 1
        store.setText(JSON.stringify([{ name, version, yaml: text }, ...list]))
      }
      if (navigator.locks) await navigator.locks.request(key, save)
      else save()
      setError('')
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setReading(false)
    }
  }
  const [error, setError] = useState('')
  const [reading, setReading] = useState(false)
  const input = useRef<HTMLInputElement>(null)
  const editor = useRef<HTMLTextAreaElement>(null)
  const [copied, setCopied] = useState('')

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

  async function transfer(action: 'apply' | 'download' | 'copy') {
    try {
      const role = readAgentYaml(text)
      if (action === 'copy') {
        try {
          await navigator.clipboard.writeText(text)
          setCopied(text)
          setError('')
        } catch {
          editor.current?.select()
          setError('Copy the selected YAML with ⌘C or Ctrl+C.')
        }
      } else if (action === 'download') {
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
          <p className="rd-muted">Codex · Role, skills, tools and sandbox</p>
        </div>
      </div>
      <div className="rd-body">
        <div className="rd-stack rd-tight">
          <div className="rd-inline">
            {apply ? (
              <select
                aria-label="Saved versions"
                className="rd-fill"
                disabled={reading || !history?.length}
                value={pinned}
                onChange={(e) => {
                  const selected = history?.[Number(e.target.value)]
                  if (selected) {
                    setText(selected.yaml)
                    setError('')
                  }
                }}
              >
                <option value={-1} disabled>
                  {history?.length ? 'Load saved version' : 'No saved versions'}
                </option>
                {history?.map((v, i) => (
                  <option key={i} value={i}>
                    {v.name} · v{v.version}
                  </option>
                ))}
              </select>
            ) : (
              <span className="rd-fill">Save for new agents</span>
            )}
            <button className="rd-btn" disabled={reading || pinned >= 0 || !history} onClick={pin}>
              {pinned >= 0 ? 'Saved' : 'Save version'}
            </button>
          </div>
          <span className="rd-muted" role="status">
            {!history
              ? 'Version library unavailable.'
              : store.temporary
                ? 'Saved in this tab only. Download before reloading.'
                : 'Versions stay in this browser. Saving adds a copy and leaves earlier versions intact.'}
          </span>
        </div>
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
          <button className="rd-btn rd-mini" disabled={reading} onClick={() => transfer('download')}>
            <Download size={14} /> Download YAML
          </button>
          <button className="rd-btn rd-mini" disabled={reading} onClick={() => transfer('copy')}>
            {copied && copied === text ? (
              <>
                <Check size={14} /> Copied
              </>
            ) : (
              <>
                <Copy size={14} /> Copy YAML
              </>
            )}
          </button>
        </div>
        <label className="rd-field">
          Agent definition
          <textarea
            ref={editor}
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
        <p className="rd-muted">
          {p.demo ? 'Demo agents ignore model and effort.' : 'Omit model and effort to inherit defaults.'}{' '}
          Account, checkout, team permissions and history stay out of the file. Review instructions for
          private details before sharing.
        </p>
        {apply && (
          <p>
            Applying replaces the role, name, skills, tools, sandbox and model preferences in this draft.
            Review the settings before creating the agent.
          </p>
        )}
      </div>
      {error && (
        <div className="rd-alert" role="alert">
          {error}
        </div>
      )}
      <div className="rd-foot">
        <button className="rd-btn" onClick={back}>
          <ArrowLeft size={14} />
          Back to draft
        </button>
        <span className="rd-fill" />
        {apply && (
          <button className="rd-primary" disabled={reading} onClick={() => transfer('apply')}>
            <Check size={14} />
            Apply YAML
          </button>
        )}
      </div>
    </div>
  )
}
