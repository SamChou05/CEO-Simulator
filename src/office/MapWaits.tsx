import { memo, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { ChevronDown, ChevronRight, ListTree } from 'lucide-react'
import type { Panel } from '../types'
import type { Pair } from './connections'
import { mapWaitPaths } from './mapWaitPaths'
import type { WaitSource } from './waitGraph'

const pageSize = 8

type Props = WaitSource & { pair?: Pair; pairs: Pair[]; open: (panel: Panel) => void }

export const MapWaits = memo(function MapWaits({ project, scope, pair, pairs, open }: Props) {
  const paths = useMemo(
    () => mapWaitPaths({ project, scope }, pair ? [pair] : pairs),
    [project, scope, pair, pairs],
  )
  const [limit, show] = useState(1)
  const next = useRef<HTMLButtonElement>(null)
  const previous = useRef(limit)
  useLayoutEffect(() => {
    if (limit > pageSize && limit > previous.current) next.current?.focus()
    previous.current = limit
  }, [limit])
  if (!paths.length) return null
  const expanded = limit > 1
  return (
    <section className="mi-paths" aria-label="Who’s waiting">
      <button
        type="button"
        className="mi-paths-toggle"
        aria-expanded={expanded}
        onClick={() => show(expanded ? 1 : pageSize)}
      >
        <ListTree size={15} aria-hidden />
        Who’s waiting
        <span className="mi-count">
          {paths.length} {paths.length === 1 ? 'path' : 'paths'}
        </span>
        <ChevronDown size={14} aria-hidden />
      </button>
      {paths.slice(0, limit).map(({ key, names, task, target }, index) => {
        const path = names.join(' → ')
        const description = names[0] + ' waits for ' + names.slice(1).join(', who waits for ')
        const action = target.label + ' · ' + target.hint
        return (
          <button
            key={key}
            ref={index === limit - pageSize ? next : undefined}
            className="mi-path"
            type="button"
            aria-label={description + ' · ' + action}
            aria-description={task.title}
            title={[task.title, path, action].join('\n')}
            onClick={() => open(target.panel)}
          >
            <span className="mi-copy">
              {expanded && <span>{task.title}</span>}
              <strong>{path}</strong>
              <span>
                <b>{target.label}</b> · {target.hint}
              </span>
            </span>
            <ChevronRight size={14} aria-hidden />
          </button>
        )
      })}
      {expanded && paths.length > limit && (
        <button type="button" className="mi-more" onClick={() => show(limit + pageSize)}>
          Show more paths · {limit} of {paths.length}
        </button>
      )}
    </section>
  )
})
