import { useRef, useState } from 'react'
import { ArrowRight, Check, Download, FileJson } from 'lucide-react'
import type { Project } from '../types'
import { MemberSummary } from './Member'
import { TeamRules } from './TeamRules'
import { validatePreset, type Preset } from './presets.mjs'
import { exportPreset, importPreset, MAX_TRANSFER_BYTES } from './transfer.mjs'

type Props = {
  source: 'import' | Preset
  library: Preset[]
  p: Project
  onSave: (preset: Preset) => void
  onCancel: () => void
}

function serialize(preset: Preset) {
  try {
    return { text: exportPreset(preset), error: '' }
  } catch (error) {
    return { text: '', error: (error as Error).message }
  }
}

function download(source: Preset, text: string) {
  const file = new Blob([text], { type: 'application/json' })
  const link = document.createElement('a')
  const slug = source.name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .slice(0, 64)
    .replace(/^-|-$/g, '')
  link.download = ['relay', source.kind, slug].filter(Boolean).join('-') + '.json'
  link.href = URL.createObjectURL(file)
  link.click()
  setTimeout(() => URL.revokeObjectURL(link.href), 1000)
}

// Transfer never receives the worker action or a way to start assignments.
export function PresetTransfer({ source, library, p, onSave, onCancel }: Props) {
  const input = useRef<HTMLInputElement>(null)
  const [{ text, error }, setContent] = useState(() =>
    source === 'import' ? { text: '', error: '' } : serialize(source),
  )
  const [reading, setReading] = useState(false)
  const [preview, setPreview] = useState<ReturnType<typeof importPreset>>()
  const [reviewed, setReviewed] = useState(false)
  const importing = source === 'import'

  async function read(file: File) {
    setReading(true)
    try {
      if (file.size > MAX_TRANSFER_BYTES) {
        setContent({ text: '', error: 'A preset file cannot exceed 512 KiB.' })
        return
      }
      const content = new TextDecoder('utf-8', { fatal: true }).decode(await file.arrayBuffer())
      setContent({ text: content, error: content.trim() ? '' : 'The selected file is empty.' })
    } catch {
      setContent({ text: '', error: 'Could not read the file. Choose a UTF-8 JSON file.' })
    } finally {
      setReading(false)
    }
  }

  function review() {
    try {
      setReviewed(false)
      setPreview(importPreset(text, library, crypto.randomUUID()))
    } catch (error) {
      setContent({ text, error: (error as Error).message })
    }
  }

  if (preview) {
    const { preset, originalName } = preview
    const lead = preset.members.find((member) => member.lead)
    // Recheck concurrent library edits and the size of the renamed portable copy.
    const issue = library.some((item) => item.id === preset.id)
      ? 'The library changed. Go back and preview this file again.'
      : validatePreset(preset, library) || serialize(preset).error
    return (
      <>
        <div key="review" className="rt-scroll rt-page">
          <div className="rd-stack">
            <div>
              <h3>
                Review {preset.kind === 'role' ? 'role preset' : 'team template'} ·{' '}
                {preset.members.length === 1 ? '1 agent' : preset.members.length + ' agents'}
              </h3>
              <p className="rd-muted">
                {p.demo ? 'Saves to the demo library.' : 'Saves in this browser for all local repositories.'}{' '}
                No agents, tasks or worktrees will be created.
              </p>
            </div>
            <label className="rd-field">
              Save as
              <input
                autoFocus
                aria-label="Save as"
                autoComplete="off"
                required
                value={preset.name}
                onChange={(e) => setPreview({ ...preview, preset: { ...preset, name: e.target.value } })}
              />
              {issue ? (
                <span role="alert" className="rd-muted rd-warn">
                  {issue}
                </span>
              ) : (
                library.some((item) => item.name.toLowerCase() === originalName.toLowerCase()) && (
                  <span className="rd-muted">
                    “{originalName}” is already in use. The existing preset will stay unchanged.
                  </span>
                )
              )}
            </label>
            {lead && (
              <p className="rd-box rd-callout">
                {lead.name} can delegate to teammates if created later as team lead.
              </p>
            )}
          </div>
          <TeamRules preset={preset} />
          {preset.members.map((member, i) => (
            <MemberSummary key={i} member={member} p={p} portable />
          ))}
        </div>
        <div className="rd-foot">
          <label className="rd-check rt-review">
            <input type="checkbox" checked={reviewed} onChange={(e) => setReviewed(e.target.checked)} />
            <span>I reviewed the instructions and settings.</span>
          </label>
          <button className="rd-btn" onClick={() => setPreview(undefined)}>
            Back
          </button>
          <button
            className="rd-primary"
            disabled={!reviewed || !!issue}
            onClick={() => onSave({ ...preset, name: preset.name.trim() })}
          >
            <Check size={15} /> Save preset
          </button>
        </div>
      </>
    )
  }

  return (
    <>
      <div className="rt-scroll rt-page rd-stack rt-transfer">
        {importing ? (
          <>
            <div className="rd-inline rd-wrap">
              <input
                hidden
                type="file"
                accept=".json,application/json"
                ref={input}
                onChange={(event) => {
                  const file = event.target.files?.[0]
                  event.target.value = ''
                  if (file) read(file)
                }}
              />
              <button className="rd-btn" disabled={reading} onClick={() => input.current?.click()}>
                <FileJson size={15} /> {reading ? 'Reading…' : 'Choose JSON file'}
              </button>
              <span className="rd-muted">One Relay role or team · Version 1 or 2 · Up to 512 KiB</span>
            </div>
            <p>Choose a file or paste JSON below. You can review the preset before saving.</p>
          </>
        ) : (
          <>
            <h3>{source.name}</h3>
            <p>
              Check the instructions and settings for private information before sharing. Agent IDs, chats and
              checkout paths are excluded.
              {!!source.rules?.length && ' Version 2 includes completion rules and their notes.'}
            </p>
          </>
        )}
        <label className="rd-field rd-fill">
          Preset JSON
          <textarea
            autoFocus
            aria-label="Preset JSON"
            spellCheck={false}
            autoCapitalize="off"
            disabled={reading}
            readOnly={!importing}
            value={text}
            placeholder={importing ? 'Paste JSON exported from Roles & teams' : undefined}
            onChange={(e) => setContent({ text: e.target.value, error: '' })}
          />
        </label>
      </div>
      <div className="rd-foot">
        <span role="status" className={'rd-muted rd-fill' + (error ? ' rd-warn' : '')}>
          {error}
        </span>
        <button className="rd-btn" onClick={onCancel}>
          Cancel
        </button>
        {importing ? (
          <button className="rd-primary" disabled={reading || !text.trim()} onClick={review}>
            Preview import <ArrowRight size={15} />
          </button>
        ) : (
          <button className="rd-primary" disabled={!text} onClick={() => download(source, text)}>
            <Download size={15} /> Download JSON
          </button>
        )}
      </div>
    </>
  )
}
