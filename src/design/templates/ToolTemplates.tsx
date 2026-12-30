import { useId, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { ComponentAccess } from '../DesignCode'
import { useDesign, type Design } from '../WorkspaceDesign'
import { addTemplateDesign, decodeToolTemplate, encodeToolTemplate, templateByteLimit } from './toolTemplate'
import './tool-templates.css'

const hasFiles = (transfer: DataTransfer | null) => transfer?.types.includes('Files')

function downloadTemplate(design: Design, space?: string) {
  const json = encodeToolTemplate(design, space)
  const url = URL.createObjectURL(new Blob([json], { type: 'application/json' }))
  const link = document.createElement('a')
  link.href = url
  link.download = 'relay-workspace-template.json'
  try {
    document.body.append(link)
    link.click()
  } finally {
    link.remove()
    window.setTimeout(() => URL.revokeObjectURL(url), 1000)
  }
}

export default function ToolTemplates({ close }: { close: () => void }) {
  const context = useDesign()
  const space = context?.space
  const projectId = context?.project?.id
  const saved = context?.design ?? null
  const hasPreview = !!context?.preview
  const input = useRef<HTMLInputElement>(null)
  const job = useRef<AbortController | null>(null)
  const checking = useRef<Design | undefined>(undefined)
  const dropHint = useId()
  const exportHint = useId()
  const [busy, setBusy] = useState<'reading' | 'checking'>()
  const [file, setFile] = useState<{ design: Design; space?: string; projectId?: string }>()
  const [error, setError] = useState('')
  const selected = file?.space === space && file?.projectId === projectId ? file?.design : undefined
  const prepared = useMemo(() => {
    if (!selected || hasPreview) return
    try {
      return { next: addTemplateDesign(saved, selected, space) }
    } catch (e) {
      return { error: e instanceof Error ? e.message : 'Could not combine these design definitions.' }
    }
  }, [selected, saved, space, hasPreview])

  useLayoutEffect(() => {
    setBusy(undefined)
    setError('')
    setFile(undefined)
    return () => {
      job.current?.abort()
      job.current = null
      checking.current = undefined
    }
  }, [space, projectId])

  const activePreview = context?.preview?.design
  useLayoutEffect(() => {
    if (activePreview && activePreview !== checking.current) job.current?.abort()
  }, [activePreview])

  useLayoutEffect(() => {
    // Prevent a file dropped outside the picker from navigating away from Relay.
    function preventNavigation(event: DragEvent) {
      if (hasFiles(event.dataTransfer)) event.preventDefault()
    }
    window.addEventListener('dragover', preventNavigation)
    window.addEventListener('drop', preventNavigation)
    return () => {
      window.removeEventListener('dragover', preventNavigation)
      window.removeEventListener('drop', preventNavigation)
    }
  }, [])

  if (!context) return null

  async function read(files: FileList) {
    if (job.current || !files.length) return
    setFile(undefined)
    setError('')
    if (files.length !== 1) {
      setError('Choose one template file at a time.')
      return
    }
    const picked = files[0]
    if (picked.size > templateByteLimit) {
      setError('The template exceeds the 256 KiB file limit.')
      return
    }

    const controller = new AbortController()
    job.current = controller
    setBusy('reading')
    try {
      const bytes = await picked.arrayBuffer()
      controller.signal.throwIfAborted()
      let text: string
      try {
        text = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
      } catch {
        throw new Error('The template file must use UTF-8 encoding.')
      }
      setFile({ design: decodeToolTemplate(text, space), space, projectId })
    } catch (e) {
      if (!controller.signal.aborted)
        setError(e instanceof Error ? e.message : 'Could not read this template file.')
    } finally {
      if (job.current === controller) {
        job.current = null
        setBusy(undefined)
      }
    }
  }

  async function preview() {
    if (!context || !prepared?.next || hasPreview || job.current) return
    const controller = new AbortController()
    job.current = controller
    checking.current = prepared.next
    setError('')
    setBusy('checking')
    try {
      // Run Relay’s isolated component, interaction and layout checks.
      await context.propose(prepared.next, context.project, controller.signal, async () => {})
      if (!controller.signal.aborted) close()
    } catch (e) {
      if (!controller.signal.aborted)
        setError(e instanceof Error ? e.message : 'Could not preview this template.')
    } finally {
      if (job.current === controller) {
        job.current = null
        checking.current = undefined
        setBusy(undefined)
      }
    }
  }

  const denied = hasPreview || !!busy
  const requestsAccess = selected?.components?.some((component) => component.permissions?.length)
  return (
    <div className="tool-templates">
      <section>
        <h3>Import a template</h3>
        <div
          className="tool-template-drop"
          onDragOver={(event) => {
            if (!hasFiles(event.dataTransfer)) return
            event.preventDefault()
            event.dataTransfer.dropEffect = denied ? 'none' : 'copy'
          }}
          onDrop={(event) => {
            if (!hasFiles(event.dataTransfer)) return
            event.preventDefault()
            event.stopPropagation()
            if (!denied) void read(event.dataTransfer.files)
          }}
        >
          <input
            ref={input}
            type="file"
            aria-label="Workspace template file"
            accept=".json,application/json"
            hidden
            disabled={denied}
            onChange={(event) => {
              if (!denied && event.currentTarget.files) void read(event.currentTarget.files)
              event.currentTarget.value = ''
            }}
          />
          <button
            className="btn"
            type="button"
            aria-describedby={dropHint}
            disabled={denied}
            onClick={() => input.current?.click()}
          >
            Choose template file
          </button>
          <span id={dropHint}>or drop one JSON file here, up to 256 KiB.</span>
        </div>
        {hasPreview && <p>Keep or discard the active design preview to use templates.</p>}
        {selected && (
          <div className="tool-template-review">
            <strong>{selected.name}</strong>
            {selected.summary && <p>{selected.summary}</p>}
            {requestsAccess ? <ComponentAccess design={selected} /> : <p>No host permissions requested.</p>}
            <details>
              <summary>Inspect template definitions</summary>
              <pre tabIndex={0} dir="ltr">
                {JSON.stringify(selected, null, 2)}
              </pre>
            </details>
            {prepared?.next && (
              <p>
                {saved ? 'Preview adds these definitions to the current design. ' : ''}
                Choose Keep design in the workspace preview to install them.
              </p>
            )}
            <button
              className="btn primary"
              type="button"
              disabled={denied || !prepared?.next}
              onClick={() => void preview()}
            >
              Preview template
            </button>
          </div>
        )}
        {busy && (
          <p role="status">
            {busy === 'reading' ? 'Reading template…' : 'Checking template behavior and layout…'}
          </p>
        )}
      </section>
      <section>
        <h3>Export a template</h3>
        <p id={exportHint}>
          The file contains design definitions only. Review source, labels and tests for private text before
          sharing.
        </p>
        <button
          className="btn"
          type="button"
          disabled={!saved || denied}
          aria-describedby={exportHint}
          onClick={() => {
            if (!saved || denied) return
            setError('')
            try {
              downloadTemplate(saved, space)
            } catch (e) {
              setError(e instanceof Error ? e.message : 'Could not download this template.')
            }
          }}
        >
          Download current design
        </button>
        {!saved && <p>Keep a design to export a template.</p>}
      </section>
      {(error || prepared?.error) && <p role="alert">{error || prepared?.error}</p>}
    </div>
  )
}
