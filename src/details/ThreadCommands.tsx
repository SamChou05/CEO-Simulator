import { useId, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react'
import { ArrowRight, LayoutTemplate, SquareSlash, Star } from 'lucide-react'
import { actions, availablePrompts, type SavedPrompt } from '../promptCommands'
import { readLocalText } from '../localDrafts'
import { uniqueById } from '../records'
import { readSaved, starters } from '../taskTemplateChoices'
import { Avatar } from '../Avatar'
import type { Project, Snapshot, Worker } from '../types'
import { connectionTargets } from './connectCommand'
import './thread-commands.css'

type Command = (typeof actions)[number][0]
const modes = { ask: 'question', tell: 'message', handoff: 'handoff', connect: 'rule' } as const
export function peerMode(command?: string) {
  return command && Object.hasOwn(modes, command) ? modes[command as keyof typeof modes] : undefined
}

type Roster = { sender: string; choices: Worker[]; p: Project; snapshot?: Snapshot }
const fold = (name: string) => name.trim().normalize().toLowerCase().replace(/\s+/g, ' ')
const address = (w: Worker) => [w.id, w.name, w.role, w.accountId ?? 'default', w.provider, w.cwd, w.codex]

// A colon separates the name from the optional message, so multi-word
// names and pasted snippets with punctuation stay intact.
function teammates({ sender, choices }: Roster, query: string) {
  const from = choices.find((w) => w.id === sender)
  if (!from || from.archived || from.provider === 'claude') return []
  return choices
    .filter(
      (w) => w.id !== sender && !w.archived && w.provider !== 'claude' && fold(w.name).startsWith(query),
    )
    .map((worker) => ({ worker, key: JSON.stringify([address(from), address(worker)]) }))
}

export function useThreadCommands(
  text: string,
  intentKey: string | undefined,
  enabled: boolean,
  roster: Roster,
  expand: (row: SavedPrompt, argument: string) => void,
  choose: (name: Command, argument?: string, targetId?: string, ruleAddress?: string) => void,
) {
  const id = useId()
  const menu = useRef<HTMLDivElement>(null)
  // Esc and the selected command apply to one draft only. A storage event
  // can replace it with identical text from another open tab.
  const draft = intentKey ?? 'legacy:' + text
  const [cursor, setCursor] = useState({ query: '', index: 0 })
  const [literal, setLiteral] = useState<string>()
  const typed = useRef<string>(undefined)
  const [route, setRoute] = useState<{
    draft: string
    search: string
    key?: string
    explicit?: boolean
    changed?: boolean
  }>()
  // Leave file paths, code and unknown directives to the normal composer.
  const match = enabled && literal !== draft && /^\/([a-z][a-z0-9_-]*|)(?:\s+([\s\S]*))?$/i.exec(text)
  // Even malformed /connect targets stay local until Esc. A rule has no
  // inline body. Never discard lines or treat them as a task.
  const connect = literal !== draft && /^\s*\/connect(?=$|[\s:@])/i.test(text)
  const prefix = connect ? 'connect' : match ? match[1].toLowerCase() : ''
  const argument = (match && match[2]?.trim()) || ''
  const peer = peerMode(prefix) ? (prefix as keyof typeof modes) : undefined
  const colon = argument.indexOf(':')
  const query = peer ? fold((colon < 0 ? argument : argument.slice(0, colon)).replace(/^@/, '')) : ''
  const { p, snapshot, sender } = roster
  const stale = p.activityStale || p.storageHold
  const invalid = connect && (!match || colon >= 0 || /[\r\n]/.test(text))
  const search = JSON.stringify([prefix, query, invalid])
  const routes = useMemo(
    () => (connect ? connectionTargets(p, snapshot, sender) : undefined),
    [connect, p, snapshot, sender],
  )
  const candidates = peer && !stale && !invalid ? teammates(roster, query) : []
  const targets = routes
    ? candidates.flatMap(({ worker }) => {
        const key = routes.get(worker.id)
        return key ? [{ worker, key }] : []
      })
    : candidates
  // Freeze options for this draft so a storage event cannot redirect Enter.
  // The task form rechecks the selected ID and name against the current library.
  const picking = prefix === 'template'
  const templates = useMemo(() => {
    if (!picking) return []
    const saved = readSaved(readLocalText('relay:templates:' + p.id))
    const term = fold(argument)
    return uniqueById([...saved, ...starters]).filter((row) => fold(row.name).includes(term))
  }, [picking, p.id, draft, argument])
  const builtin =
    picking || peer || !match || (match[2] !== undefined && prefix !== 'goal' && prefix !== 'ui')
      ? []
      : actions.filter(([name]) => name.startsWith(prefix))
  // Hold the original rows until the draft changes. Recheck the chosen
  // command at expansion so another tab cannot replace a prompt under Enter.
  const saved = useMemo(
    () =>
      match && !peer && !picking && !connect
        ? availablePrompts().filter((row) =>
            match[2] !== undefined ? row.name === prefix : row.name.startsWith(prefix),
          )
        : [],
    [draft, !!match, peer, picking, connect, prefix],
  )
  const options: Array<{ name: string; prompt?: SavedPrompt; action?: (typeof actions)[number] }> = [
    ...builtin
      .filter(([name]) => name !== 'ui' || !saved.some((row) => row.name === 'ui'))
      .map((action) => ({ name: action[0], action })),
    ...saved.map((prompt) => ({ name: prompt.name, prompt })),
  ]
  const rank = (option: (typeof options)[number]) =>
    option.name === prefix ? 0 : option.prompt?.favorite ? 1 : option.prompt ? 2 : 3
  options.sort((a, b) => rank(a) - rank(b))
  // Keep an address, never a row number. A new namesake, a missing recipient
  // or an externally restored draft requires an explicit choice.
  const canSuggest = candidates.length === 1 && (!connect || !!query)
  const lost =
    connect &&
    route?.draft === draft &&
    !!route.key &&
    ((!route.explicit && !canSuggest) || !targets.some((t) => t.key === route.key))
  useLayoutEffect(() => {
    if (!peer) setRoute(undefined)
    else if (route?.draft !== draft) {
      const edited = typed.current === text
      if (edited && route?.search === search) setRoute({ ...route, draft })
      else setRoute({ draft, search, key: edited && canSuggest ? targets[0]?.key : undefined })
    } else if (lost) setRoute({ draft, search, changed: true })
    typed.current = undefined
  }, [draft, peer, lost])
  const index = peer
    ? targets.findIndex((t) => !lost && t.key === route?.key && route.draft === draft)
    : cursor.query === draft
      ? cursor.index
      : 0
  const selected = picking
    ? 'template'
    : (peer ?? (options[index]?.prompt ? 'prompts' : options[index]?.action?.[0]))
  const active = !!selected
  const ready = picking ? !!templates[index] : !peer || !!targets[index]
  const count = picking ? templates.length : peer ? targets.length : options.length
  function peerStatus() {
    if (!enabled) return 'Edit this draft to use commands.'
    if (stale) return 'Waiting for a fresh roster.'
    if (invalid) return 'Use /connect Name only. Add your note in the rule editor.'
    if (route?.key || route?.changed) return 'Teammate changed. Choose again.'
    if (count) return 'Choose a teammate to continue.'
    if (candidates.length) return 'Check both agents’ accounts before connecting.'
    return query ? 'No matching teammate.' : 'No available teammates.'
  }

  useLayoutEffect(() => {
    if (active && ready && menu.current) {
      const el = menu.current.children[index] as HTMLElement
      const top = el.offsetTop
      const bottom = top + el.offsetHeight
      if (top < menu.current.scrollTop) menu.current.scrollTop = top
      else if (bottom > menu.current.scrollTop + menu.current.clientHeight)
        menu.current.scrollTop = bottom - menu.current.clientHeight
    }
  }, [active, ready, index, text])

  function select(i = index) {
    if (picking) {
      const template = templates[i]
      if (template) choose('template', template.name, template.id)
    } else if (peer) {
      const to = targets[i]?.worker.id
      if (to) choose(peer, colon < 0 ? undefined : argument.slice(colon + 1).trim(), to, routes?.get(to))
    } else {
      const option = options[i]
      if (option?.prompt) expand(option.prompt, argument)
      else if (option?.action) choose(option.action[0], argument || undefined)
    }
  }

  function onKeyDown(e: KeyboardEvent<HTMLTextAreaElement>) {
    if (!active) return false
    if (e.nativeEvent.isComposing) {
      if (e.key === 'Escape') e.stopPropagation()
      return false
    }
    if (e.shiftKey || e.altKey) return false
    if (e.key === 'Escape') setLiteral(draft)
    else if (e.key === 'Enter') {
      if (!e.repeat) select()
    } else if (count && (e.key === 'ArrowUp' || e.key === 'ArrowDown') && !e.metaKey && !e.ctrlKey) {
      const step = e.key === 'ArrowUp' ? -1 : 1
      const next = index < 0 ? (step === 1 ? 0 : count - 1) : (index + step + count) % count
      if (peer) setRoute({ draft, search, key: targets[next].key, explicit: true })
      else setCursor({ query: draft, index: next })
    } else return false
    e.preventDefault()
    e.stopPropagation()
    return true
  }

  function item(i: number) {
    return {
      type: 'button' as const,
      role: 'option',
      tabIndex: -1,
      'aria-selected': i === index,
      id: id + '-' + i,
      onMouseDown: (event: React.MouseEvent) => event.preventDefault(),
      onClick: () => select(i),
    }
  }
  return {
    active,
    ready,
    selected,
    onKeyDown,
    select,
    edited: (value?: string) => {
      typed.current = value
      setLiteral(undefined)
    },
    input: active
      ? {
          'aria-controls': id,
          'aria-autocomplete': 'list' as const,
          'aria-activedescendant': ready ? id + '-' + index : undefined,
          'aria-describedby': peer || picking ? id + '-hint' : undefined,
        }
      : undefined,
    list: active && (
      <div className="rd-command-popup">
        {peer && (
          <div id={id + '-hint'} className="rd-command-hint">
            <strong>/{peer}</strong> Name
            {connect
              ? ' · Review a completion rule'
              : peer === 'ask'
                ? ': question'
                : peer === 'tell'
                  ? ': message'
                  : ': result'}
            {!ready && <div role="status">{peerStatus()}</div>}
          </div>
        )}
        {picking && (
          <div id={id + '-hint'} className="rd-command-hint">
            <strong>/template</strong> Filter by name · Open a task draft
            {!count && <div role="status">No matching templates.</div>}
          </div>
        )}
        <div
          role="listbox"
          aria-label={picking ? 'Task templates' : peer ? 'Teammates' : 'Thread commands'}
          id={id}
          ref={menu}
        >
          {templates.map((template, i) => (
            <button {...item(i)} className="rd-command-peer" key={template.id + ':' + draft}>
              <LayoutTemplate size={16} />
              <span>
                <strong className="rd-ellipsis">{template.name}</strong>
                <span className="rd-ellipsis">{template.title}</span>
              </span>
              <ArrowRight size={15} />
            </button>
          ))}
          {targets.map(({ worker, key }, i) => (
            <button {...item(i)} className="rd-command-peer" key={key + ':' + draft}>
              <Avatar size={24} skin={worker.skin} />
              <span>
                <strong>
                  <bdi>{worker.name}</bdi>
                </strong>
                <span className="rd-ellipsis">{worker.role}</span>
              </span>
              <ArrowRight size={15} />
            </button>
          ))}
          {options.map(({ action, name, prompt }, i) => {
            if (prompt) {
              const Icon = prompt.favorite ? Star : SquareSlash
              return (
                <button {...item(i)} className="rd-command-saved" key={prompt.id + ':' + draft}>
                  <Icon size={15} />
                  <strong className="rd-ellipsis">/{name}</strong>
                  <span className="rd-ellipsis">{prompt.body}</span>
                </button>
              )
            }
            if (!action) return null
            const [, label, Icon] = action
            return (
              <button {...item(i)} key={name + ':' + draft}>
                <Icon size={15} />
                <strong>/{name}</strong>
                <span className="rd-ellipsis">{argument ? 'Review goal draft' : label}</span>
              </button>
            )
          })}
        </div>
        <div className="rd-command-help">
          ↑ ↓ Select · Enter {peer ? 'Review' : options[index]?.prompt ? 'Insert prompt' : 'Open'} · Esc Keep
          as text
        </div>
      </div>
    ),
  }
}
