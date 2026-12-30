import { useState } from 'react'
import { CodeXml } from 'lucide-react'
import { designLimits } from '../../server/design-spec.mjs'
import { apiSourceLimit } from '../../server/component-api-spec.mjs'
import { apiScope, operationLabels } from './componentActions'
import { useDesign, type Design } from './WorkspaceDesign'

const placement = { workspace: 'Workspace', sidebar: 'Sidebar', chat: 'Chat', abovePrompt: 'New thread' }

export function ComponentAccess({ design }: { design: Design }) {
  const space = useDesign()?.space
  const requested = [...new Set(design.components?.flatMap((c) => c.permissions ?? []) ?? [])].filter(
    (kind) => kind !== 'api',
  )
  const apis = design.components?.flatMap((c) => c.apis?.map((api) => ({ component: c.id, api })) ?? []) ?? []
  if (!requested.length && !apis.length) return null
  return (
    <div className="design-access">
      <strong>Requires approval each time</strong>
      <ul>
        {requested.map((kind) => (
          <li key={kind}>{operationLabels[kind as keyof typeof operationLabels]}</li>
        ))}
        {apis.map(({ component, api }) => (
          <li key={component + '/' + api.id}>
            <strong>
              {component} / {api.id}
            </strong>{' '}
            · {apiScope(api, space)}
          </li>
        ))}
      </ul>
    </div>
  )
}

export function DesignCode({
  design,
  busy,
  preview,
  onEdit,
}: {
  design: Design
  busy: boolean
  onEdit: (dirty: boolean) => void
  preview: (next: Design) => void
}) {
  const [edits, edit] = useState<Record<string, string>>({})
  const space = useDesign()?.space
  if (!design.components?.length) return null
  const components = design.components
  const current = (id: string, source: string) => (Object.hasOwn(edits, id) ? edits[id] : source)
  const entries = components.flatMap((c) => [
    {
      id: c.id,
      label: c.name,
      where: space && c.location === 'abovePrompt' ? 'Above prompt' : placement[c.location],
      source: c.source,
      max: designLimits.source,
    },
    ...(c.apis?.map((api) => ({
      id: c.id + '/' + api.id,
      label: c.name + ' / ' + api.id + ' API',
      where: 'Relay host',
      source: api.source,
      max: apiSourceLimit,
    })) ?? []),
  ])
  const changed = Object.keys(edits).length > 0
  function previewEdits() {
    preview({
      ...design,
      components: components.map((c) => ({
        ...c,
        source: current(c.id, c.source),
        ...(c.apis && {
          apis: c.apis.map((api) => ({ ...api, source: current(c.id + '/' + api.id, api.source) })),
        }),
      })),
    })
  }
  return (
    <details className="design-code">
      <summary>
        <CodeXml size={15} />
        Component code ({components.length})
      </summary>
      {entries.map(({ id, label, where, source, max }) => (
        <label key={id}>
          <span>
            {label}
            <small>{where}</small>
          </span>
          <textarea
            aria-label={label + ' source'}
            dir="ltr"
            spellCheck={false}
            autoCapitalize="none"
            autoCorrect="off"
            rows={10}
            value={current(id, source)}
            maxLength={max}
            disabled={busy}
            onChange={(event) => {
              const value = event.target.value
              const next = { ...edits, [id]: value }
              if (value === source) delete next[id]
              edit(next)
              onEdit(Object.keys(next).length > 0)
            }}
          />
        </label>
      ))}
      {changed && (
        <div>
          <button
            type="button"
            className="link"
            disabled={busy}
            onClick={() => {
              onEdit(false)
              edit({})
            }}
          >
            Revert edits
          </button>
          <button
            type="button"
            className="btn"
            disabled={busy || Object.values(edits).some((value) => !value.trim())}
            onClick={previewEdits}
          >
            Preview code
          </button>
        </div>
      )}
    </details>
  )
}
