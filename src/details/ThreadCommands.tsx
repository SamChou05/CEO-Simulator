import { useId, useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react'
import {
  Activity,
  BookOpen,
  ChartNoAxesColumn,
  ListOrdered,
  MessageSquare,
  Plus,
  Target,
  UserRound,
} from 'lucide-react'
import './thread-commands.css'

const actions = [
  ['goal', 'Edit the agent’s goal', Target],
  ['task', 'Plan a new assignment', Plus],
  ['message', 'Write to a teammate', MessageSquare],
  ['queue', 'See tasks and queue order', ListOrdered],
  ['activity', 'Inspect recent activity', Activity],
  ['brief', 'Open the project brief', BookOpen],
  ['usage', 'Check usage and limits', ChartNoAxesColumn],
  ['profile', 'Edit this agent', UserRound],
] as const

type Command = (typeof actions)[number][0]

// Only a complete /goal accepts text. Leave file paths, code and
// unknown directives to the normal composer.
export function useThreadCommands(
  text: string,
  intentKey: string | undefined,
  enabled: boolean,
  choose: (name: Command, argument?: string) => void,
) {
  const id = useId()
  const menu = useRef<HTMLDivElement>(null)
  // Esc and the selected command apply to one draft only. A storage event
  // can replace it with identical text from another open tab.
  const draft = intentKey ?? 'legacy:' + text
  const [cursor, setCursor] = useState({ query: '', index: 0 })
  const [literal, setLiteral] = useState<string>()
  const match = enabled && literal !== draft && /^\/([a-z]*)(?:\s+([\s\S]*))?$/i.exec(text)
  const prefix = match ? match[1].toLowerCase() : ''
  const argument = (match && match[2]?.trim()) || undefined
  const options =
    !match || (match[2] !== undefined && prefix !== 'goal')
      ? []
      : actions.filter(([name]) => name.startsWith(prefix))
  const index = cursor.query === draft ? cursor.index : 0
  const current = options[index]
  const active = !!current

  useLayoutEffect(() => {
    if (active && menu.current) {
      const el = menu.current.children[index] as HTMLElement
      const top = el.offsetTop
      const bottom = top + el.offsetHeight
      if (top < menu.current.scrollTop) menu.current.scrollTop = top
      else if (bottom > menu.current.scrollTop + menu.current.clientHeight)
        menu.current.scrollTop = bottom - menu.current.clientHeight
    }
  }, [active, index, text])

  function onKeyDown(e: KeyboardEvent<HTMLTextAreaElement>) {
    if (!active || e.nativeEvent.isComposing || e.shiftKey || e.altKey) return false
    if (e.key === 'Escape') setLiteral(draft)
    else if (e.key === 'Enter') {
      if (!e.repeat) choose(current[0], argument)
    } else if ((e.key === 'ArrowUp' || e.key === 'ArrowDown') && !e.metaKey && !e.ctrlKey) {
      const step = e.key === 'ArrowUp' ? -1 : 1
      setCursor({ query: draft, index: (index + step + options.length) % options.length })
    } else return false
    e.preventDefault()
    e.stopPropagation()
    return true
  }

  return {
    active,
    selected: current?.[0],
    onKeyDown,
    select: () => current && choose(current[0], argument),
    edited: () => {
      setLiteral(undefined)
      if (cursor.index) setCursor({ query: '', index: 0 })
    },
    input: active
      ? {
          'aria-controls': id,
          'aria-autocomplete': 'list' as const,
          'aria-activedescendant': id + '-' + index,
        }
      : undefined,
    list: active && (
      <div className="rd-command-popup">
        <div role="listbox" aria-label="Thread commands" id={id} ref={menu}>
          {options.map(([name, label, Icon], i) => (
            <button
              type="button"
              role="option"
              key={name + ':' + draft}
              tabIndex={-1}
              aria-selected={i === index}
              id={id + '-' + i}
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => choose(name, argument)}
            >
              <Icon size={15} />
              <strong>/{name}</strong>
              <span className="rd-ellipsis">{argument ? 'Review goal draft' : label}</span>
            </button>
          ))}
        </div>
        <div className="rd-command-help">↑ ↓ Select · Enter Open · Esc Keep as text</div>
      </div>
    ),
  }
}
