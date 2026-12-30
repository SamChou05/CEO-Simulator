import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { Terminal } from '@xterm/xterm'
import { FitAddon } from '@xterm/addon-fit'
import '@xterm/xterm/css/xterm.css'
import type { ProjectAction } from '../ProjectActions'
import { unique } from '../records'
import { splitTarget, type SplitTarget } from './split'
import { terminalAddress } from './location'

type Catalog = {
  checkout?: string
  actions: ProjectAction[]
  warnings: string[]
  root?: string
  cwd: string
  branch: string
}
export type Session = {
  id: string
  title: string
  openedAt: number
  exit: null | { exitCode: number; signal?: number }
  stopping: boolean
  claudeProfile?: string
  action?: string
  purpose?: ProjectAction['purpose']
}
export type RunningShell = Pick<Session, 'id' | 'title' | 'openedAt' | 'stopping'> & { cwd: string }
type Packet =
  | ({ type: 'catalog' } & Catalog)
  | { type: 'sessions'; items: Session[]; running?: RunningShell[] }
  | { type: 'data'; data: string; id: string }
  | { type: 'attached'; buffer: string; id: string; readOnly: boolean }
  | { type: 'removed'; id: string }
  | { type: 'error'; message: string }
type Send = (packet: Record<string, unknown>) => void

// Only the server-confirmed ID belongs in this tab's storage. An empty string
// means stay detached, while an absent key is a first visit to this scope.
const preferred = new Map<string, string>()
function preference(key: string) {
  if (preferred.has(key)) return preferred.get(key)
  try {
    return sessionStorage.getItem(key) ?? undefined
  } catch {
    return ''
  }
}

function remember(key: string, id: string) {
  preferred.set(key, id)
  try {
    sessionStorage.setItem(key, id)
  } catch {
    // Keep the in-memory choice when storage is unavailable.
  }
}

export type TerminalSource = { initialSession?: string | null; target?: SplitTarget }

export function useTerminal(
  project: string,
  worker: string,
  source: TerminalSource | undefined,
  focused: boolean,
  pinned: SplitTarget | undefined,
  foreground = true,
  docked = false,
) {
  const host = useRef<HTMLDivElement>(null)
  // A changed checkout remounts Shell. Don't connect to the replacement
  // under another panel or carry the previous checkout's selection into it.
  const [startup, setStartup] = useState<'restore' | 'defer' | 'detached'>(foreground ? 'restore' : 'defer')
  if (foreground && startup === 'defer') setStartup('detached')
  // Keep the socket and scrollback while covered. Even passive output can
  // make xterm send a query response, and replay must not steal focus.
  const visible = useRef(foreground)
  const currentPane = useRef(focused)
  const targetPane = useRef(pinned)
  const choice = useRef<string | undefined>(undefined)
  const search = new URLSearchParams({ project, worker }).toString()
  const key = 'relay.terminal.selection.v1.' + search
  useLayoutEffect(() => {
    currentPane.current = focused
    targetPane.current = pinned
    if (focused && choice.current !== undefined) remember(key, choice.current)
    return () => {
      currentPane.current = false
    }
  }, [focused, pinned, key])
  useLayoutEffect(() => {
    visible.current = foreground
    return () => {
      visible.current = false
    }
  }, [foreground])
  const [locationSelection, setLocationSelection] = useState<{ text: string; current: () => boolean }>()
  const [sessions, setSessions] = useState<Session[]>([])
  const [running, setRunning] = useState<RunningShell[]>([])
  const [attachment, setAttachment] = useState<{ id: string; readOnly: boolean }>()
  const [catalog, setCatalog] = useState<Catalog>()
  const [error, setError] = useState('')
  const [connected, setConnected] = useState(false)
  const [pending, setPending] = useState(false)
  const send = useRef<Send>(() => {})
  const display = useRef<Terminal | null>(null)
  useEffect(() => {
    if (!source || startup === 'defer') return
    // Each socket restores its own confirmed choice. Only the focused pane
    // updates the single selection restored when Terminal is reopened.
    function choose(id: string) {
      choice.current = id
      if (currentPane.current) remember(key, id)
    }
    const url = 'ws://' + location.host + '/api/terminal?' + search
    const el = host.current!
    const term = new Terminal({
      fontFamily: '"SF Mono", Menlo, Consolas, monospace',
      fontSize: 13,
      scrollback: 5000,
      disableStdin: true,
      cursorBlink: true,
      theme: {
        background: '#161720',
        foreground: '#e8e8f6',
        cursor: '#b1a5ff',
        selectionBackground: '#4a4274',
      },
      allowProposedApi: false,
    })
    display.current = term
    const fit = new FitAddon()
    term.loadAddon(fit)
    term.open(el)
    const resize = () => {
      if (el.clientWidth > 45 && el.clientHeight > 42) fit.fit()
    }
    const observer = new ResizeObserver(resize)
    observer.observe(el)
    let socket: WebSocket,
      disposed = false,
      retry = 0,
      selected = '',
      target = startup === 'detached' && !source.target ? null : source.initialSession,
      initialTarget = source.target,
      revision = 0,
      selectionRevision = 0,
      replaying = false,
      coveredWrites = 0,
      readOnly = true,
      attempts = 0
    // An empty request ID means a new shell. Undefined means no request.
    let requested: string | undefined
    const transmit: Send = (packet) => {
      if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify(packet))
    }
    function clearLocation() {
      selectionRevision++
      setLocationSelection(undefined)
    }
    term.onSelectionChange(() => {
      if (disposed) return
      const range = term.getSelectionPosition()
      // Ignore large scrollback selections without copying them into React.
      if (
        !range ||
        !visible.current ||
        !selected ||
        requested !== undefined ||
        replaying ||
        range.end.y - range.start.y > 256
      )
        return clearLocation()
      const text = terminalAddress(term.getSelection())
      if (!text) return clearLocation()
      const attached = revision
      const change = ++selectionRevision
      setLocationSelection({
        text,
        current: () =>
          !disposed &&
          !document.hidden &&
          visible.current &&
          socket.readyState === WebSocket.OPEN &&
          !replaying &&
          revision === attached &&
          selectionRevision === change &&
          term.getSelection() === text,
      })
    })
    term.onData((data) => {
      if (
        disposed ||
        !visible.current ||
        !currentPane.current ||
        coveredWrites ||
        !selected ||
        replaying ||
        readOnly
      )
        return
      for (let i = 0; i < data.length; i += 16384)
        transmit({ type: 'input', id: selected, data: data.slice(i, i + 16384) })
    })
    term.onResize(({ cols, rows }) => {
      if (selected) transmit({ type: 'resize', id: selected, cols, rows })
    })
    function detach() {
      clearLocation()
      revision++
      selected = ''
      readOnly = true
      replaying = false
      setAttachment(undefined)
      term.options.disableStdin = true
      term.reset()
      choose('')
    }
    function connect() {
      let restore = true
      // Reconnection may span a trip to Preview and back.
      let focusRequested =
        (!docked && revision === 0 && !targetPane.current) || el.contains(document.activeElement)
      let listed: Session[] = []
      let scope: Catalog | undefined
      requested = undefined
      socket = new WebSocket(url, 'relay.terminal.v1')
      send.current = (packet) => {
        if (packet.type === 'start' || packet.type === 'startClaude' || packet.type === 'attach') {
          focusRequested = true
          // If the acknowledgement is lost, never fall back to the old process.
          requested = typeof packet.id === 'string' ? packet.id : ''
          target = undefined
          initialTarget = undefined
          if (!requested || requested !== selected) detach()
          else clearLocation()
        } else if (
          packet.type === 'refresh' ||
          ((packet.type === 'remove' || packet.type === 'stop') && packet.id === selected)
        ) {
          // A pending metadata lookup may finish before the server replies.
          clearLocation()
        }
        transmit(packet)
      }
      function restoreSelection(items: Session[], live: RunningShell[]) {
        // Opening the overview alone preserves the earlier choice.
        if (target === null) return
        const last = target ?? choice.current ?? preference(key)
        if (last === '') {
          if (targetPane.current) setError('Session unavailable. Return to one pane and choose a tab.')
          return
        }
        // A first visit or an explicit overview choice stays detached until confirmed.
        if (last === undefined || target !== undefined) choose('')
        target = undefined
        const id = last ?? (items.length === 1 ? items[0].id : undefined)
        if (!id) return
        const pin = initialTarget ?? targetPane.current
        if (
          pin &&
          (id !== pin.id ||
            scope?.root !== pin.root ||
            scope?.cwd !== pin.cwd ||
            splitTarget(items, live, id, pin.root, pin.cwd)?.openedAt !== pin.openedAt)
        ) {
          choose('')
          setError('This session is no longer available in this checkout.')
          return
        }
        if (!items.some((item) => item.id === id)) {
          choose('')
          setError('That shell is unavailable. Choose a terminal tab or start a new shell.')
          return
        }
        requested = id
        transmit({ type: 'attach', id })
      }
      socket.onopen = () => {
        if (disposed) return
        setError('')
        setConnected(true)
        attempts = 0
      }
      socket.onmessage = (e) => {
        if (disposed) return
        const message: Packet = JSON.parse(e.data)
        switch (message.type) {
          case 'catalog':
            clearLocation()
            setError('')
            scope = message
            setCatalog(message)
            break
          case 'error':
            clearLocation()
            setPending(false)
            setError(message.message)
            break
          case 'sessions': {
            const previous = listed.find((item) => item.id === selected)
            listed = message.items
            setSessions(listed)
            setRunning(message.running || [])
            if (restore && !selected && requested === undefined)
              restoreSelection(listed, message.running || [])
            restore = false
            const pin = initialTarget ?? targetPane.current
            const current = listed.find((x) => x.id === selected)
            if (pin && (selected || requested) && unique(listed, pin.id)?.openedAt !== pin.openedAt) {
              requested = undefined
              detach()
              setError('This session is no longer available in this checkout.')
              break
            }
            if (previous && (previous.openedAt !== current?.openedAt || current.stopping)) clearLocation()
            if ((selected && !current) || (requested && !listed.some((x) => x.id === requested))) {
              requested = undefined
              detach()
            }
            readOnly = !current || !!current.exit || current.stopping
            term.options.disableStdin = replaying || readOnly
            break
          }
          case 'removed':
            if (message.id === selected || message.id === requested) {
              initialTarget = undefined
              requested = undefined
              detach()
              if (targetPane.current) setError('Session removed.')
            }
            break
          case 'attached': {
            if (requested === undefined) return
            // A new PTY is attached before its first listing. An already
            // listed ID can only be a delayed response to an earlier switch.
            if (requested ? message.id !== requested : listed.some((x) => x.id === message.id)) return
            requested = undefined
            setPending(false)
            setError('')
            clearLocation()
            initialTarget = undefined
            selected = message.id
            target = undefined
            choose(selected)
            readOnly = message.readOnly
            replaying = true
            term.options.disableStdin = true
            const current = ++revision
            const focus = focusRequested && visible.current && currentPane.current
            // xterm parses writes asynchronously. Flush old output before
            // resetting, and suppress terminal query replies during replay.
            term.write('', () => {
              if (!disposed && revision === current) term.reset()
            })
            term.write(message.buffer, () => {
              if (disposed || revision !== current) return
              replaying = false
              term.options.disableStdin = readOnly
              setAttachment({ id: selected, readOnly: message.readOnly })
              resize()
              transmit({ type: 'resize', id: selected, cols: term.cols, rows: term.rows })
              // Dock restores and delayed replies must leave a map selection
              // or a chat draft focused. Only follow an explicit shell action
              // while the user is still interacting with this terminal.
              if (
                focus &&
                currentPane.current &&
                visible.current &&
                (!docked || el.closest('.terminal-dock')?.contains(document.activeElement))
              )
                term.focus()
            })
            break
          }
          case 'data':
            if (message.id !== selected) break
            if (visible.current && currentPane.current) term.write(message.data)
            else {
              // Parsing can finish after Back or a pane switch. Suppress
              // responses until writes queued while inactive have drained.
              coveredWrites++
              term.write(message.data, () => coveredWrites--)
            }
            break
        }
      }
      socket.onclose = (e) => {
        if (disposed) return
        clearLocation()
        setConnected(false)
        setPending(false)
        setCatalog(undefined)
        revision++
        selected = ''
        setAttachment(undefined)
        setSessions([])
        setRunning([])
        term.options.disableStdin = true
        if (e.code !== 1008) retry = window.setTimeout(connect, Math.min(8000, 650 * 2 ** attempts++))
      }
    }
    connect()
    return () => {
      disposed = true
      clearTimeout(retry)
      socket.close()
      observer.disconnect()
      term.dispose()
      display.current = null
      choice.current = undefined
      send.current = () => {}
      setSessions([])
      setRunning([])
      setCatalog(undefined)
      setAttachment(undefined)
      setLocationSelection(undefined)
      setConnected(false)
      setPending(false)
      setError('')
    }
  }, [key, search, source, startup, docked])
  const start = (fingerprint?: string, claude?: { name: string; review: string }) => {
    const t = display.current
    if (!connected || !t || pending) return
    setPending(true)
    setError('')
    const size = { cols: t.cols, rows: t.rows }
    send.current(
      claude
        ? { type: 'startClaude', ...size, ...claude, checkout: catalog?.checkout }
        : { type: 'start', ...size, fingerprint },
    )
  }
  const active = attachment?.id ?? ''
  const session = sessions.find((s) => s.id === active)
  const liveDevelopment =
    connected &&
    !pending &&
    !error &&
    attachment?.readOnly === false &&
    session?.purpose === 'dev' &&
    session.exit === null &&
    session.stopping === false
  return {
    host,
    focus: () => display.current?.focus(),
    writable: attachment?.readOnly === false,
    active,
    session,
    liveDevelopment,
    locationSelection,
    sessions,
    running,
    catalog,
    connected,
    error,
    pending,
    start,
    send: (packet: Record<string, unknown>) => send.current(packet),
    selection: () => display.current?.getSelection(),
  }
}
