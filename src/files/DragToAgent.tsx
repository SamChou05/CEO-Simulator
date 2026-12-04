import { useLayoutEffect, useRef } from 'react'
import { GripVertical } from 'lucide-react'
import { beginDrag, endDrag, type DropScope } from './agentDrop'
import type { Excerpt, Selection } from './excerpts'
import './drag-to-agent.css'

type Props = {
  scope: DropScope
  pick: Excerpt
  whole: boolean
  draft: (selection: Selection) => void
}

export function DragToAgent({ scope, pick, whole, draft }: Props) {
  const trigger = useRef<HTMLButtonElement>(null)
  useLayoutEffect(() => {
    const source = trigger.current!
    return () => endDrag(source)
  }, [pick, scope.project.id, scope.cwd])
  const item = whole ? 'file' : 'lines'
  return (
    <button
      className="files-drag"
      type="button"
      ref={trigger}
      draggable
      aria-label={'Draft task with ' + (whole ? 'whole file' : 'selected lines')}
      aria-description="Drag to a Map agent in this checkout or press Enter to choose an agent in a draft."
      title={'Drag ' + item + ' to a Map agent in this checkout, or click to choose an agent in a draft'}
      onDragStart={(event) =>
        beginDrag(event, scope, (target) => draft({ excerpt: pick, add: false, target }))
      }
      onDragEnd={(event) => endDrag(event.currentTarget)}
      onClick={() => draft({ excerpt: pick, add: false })}
    >
      <GripVertical size={14} /> Drag {item}
    </button>
  )
}
