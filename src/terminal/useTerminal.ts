import { useEffect, useRef, useState } from 'react'
import { Terminal } from '@xterm/xterm'
import { FitAddon } from '@xterm/addon-fit'
import '@xterm/xterm/css/xterm.css'

type Action = {
  source: string
  name: string
  launch: string
  steps: { name: string; command: string }[]
  fingerprint: string
}
type Catalog = { actions: Action[]; warnings: string[]; cwd: string; branch: string }
type Session = {
  id: string
  title: string
  openedAt: number
  exit: null | { exitCode: number; signal?: number }
  stopping: boolean
  action?: string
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
const preferred = new Map<string, string>()

export function useTerminal(project: string, worker: string, initialSession?: string | null) {
  const host = useRef<HTMLDivElement>(null)
  const [sessions, setSessions] = useState<Session[]>([])
  const [running, setRunning] = useState<RunningShell[]>([])
  const [active, setActive] = useState('')
  const [catalog, setCatalog] = useState<Catalog>()
  const [error, setError] = useState('')
  const [connected, setConnected] = useState(false)
  const [pending, setPending] = useState(false)
  const send = useRef<Send>(() => {})
  const display = useRef<Terminal | null>(null)
  useEffect(() => {
    const search = new URLSearchParams({ project, worker }).toString()
    const url = 'ws://' + location.host + '/api/terminal?' + search
    const el = host.current!
    const term = new Terminal({
      fontFamily: '"SF Mono", Menlo, Consolas, monospace',
      fontSize: 13,
      scrollback: 5000,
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
      target = initialSession,
      revision = 0,
      replaying = false,
      readOnly = true,
      attempts = 0
    const transmit: Send = (packet) => {
      if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify(packet))
    }
    send.current = transmit
    term.onData((data) => {
      if (!selected) return
      for (let i = 0; i < data.length; i += 16384)
        transmit({ type: 'input', id: selected, data: data.slice(i, i + 16384) })
    })
    term.onResize(({ cols, rows }) => {
      if (selected) transmit({ type: 'resize', id: selected, cols, rows })
    })
    function connect() {
      let restore = true
      socket = new WebSocket(url, 'relay.terminal.v1')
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
            setError('')
            setCatalog(message)
            break
          case 'error':
            setPending(false)
            setError(message.message)
            break
          case 'sessions': {
            setSessions(message.items)
            setRunning(message.running || [])
            if (restore && !selected) {
              // Only the first list restores a tab. A removed session must
              // never redirect input to another shell after a disconnect.
              restore = false
              // Opening the overview alone (null) must not attach a shell.
              const last = target === undefined ? preferred.get(search) : target
              const session =
                last === undefined ? message.items.at(-1) : message.items.find((x) => x.id === last)
              if (session) transmit({ type: 'attach', id: session.id })
              else if (last)
                setError('That shell is unavailable. Choose a terminal tab or start a new shell.')
            }
            const current = message.items.find((x) => x.id === selected)
            readOnly = !current || !!current.exit || current.stopping
            term.options.disableStdin = replaying || readOnly
            break
          }
          case 'removed':
            if (message.id === selected) {
              revision++
              setActive('')
              selected = ''
              term.options.disableStdin = true
              term.reset()
              preferred.delete(search)
            }
            break
          case 'attached': {
            setPending(false)
            setError('')
            selected = message.id
            target = undefined
            preferred.set(search, selected)
            readOnly = message.readOnly
            replaying = true
            term.options.disableStdin = true
            const current = ++revision
            // xterm parses writes asynchronously. Flush old output before
            // resetting, and suppress terminal query replies during replay.
            term.write('', () => {
              if (!disposed && revision === current) term.reset()
            })
            term.write(message.buffer, () => {
              if (disposed || revision !== current) return
              replaying = false
              term.options.disableStdin = readOnly
              setActive(selected)
              resize()
              transmit({ type: 'resize', id: selected, cols: term.cols, rows: term.rows })
              term.focus()
            })
            break
          }
          case 'data':
            if (message.id === selected) term.write(message.data)
            break
        }
      }
      socket.onclose = (e) => {
        if (disposed) return
        setConnected(false)
        setPending(false)
        setCatalog(undefined)
        revision++
        selected = ''
        setActive('')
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
    }
  }, [project, worker, initialSession])
  const start = (fingerprint?: string) => {
    const t = display.current
    if (!connected || !t || pending) return
    setPending(true)
    setError('')
    send.current({ type: 'start', cols: t.cols, rows: t.rows, fingerprint })
  }
  return {
    host,
    active,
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
