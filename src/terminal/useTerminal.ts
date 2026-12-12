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
type Packet =
  | ({ type: 'catalog' } & Catalog)
  | { type: 'sessions'; items: Session[] }
  | { type: 'data'; data: string; id: string }
  | { type: 'attached'; buffer: string; id: string; readOnly: boolean }
  | { type: 'removed'; id: string }
  | { type: 'error'; message: string }
type Send = (packet: Record<string, unknown>) => void
const preferred = new Map<string, string>()

export function useTerminal(project: string, worker: string) {
  const host = useRef<HTMLDivElement>(null)
  const [sessions, setSessions] = useState<Session[]>([])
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
            setCatalog(message)
            break
          case 'error':
            setPending(false)
            setError(message.message)
            break
          case 'sessions': {
            setSessions(message.items)
            if (!selected && message.items.length) {
              const last = preferred.get(search)
              const id = message.items.find((x) => x.id === last)?.id || message.items.at(-1)!.id
              transmit({ type: 'attach', id })
            }
            const current = message.items.find((x) => x.id === selected)
            term.options.disableStdin = !!current?.exit || !!current?.stopping
            break
          }
          case 'removed':
            if (message.id === selected) {
              setActive('')
              selected = ''
              term.reset()
              preferred.delete(search)
            }
            break
          case 'attached': {
            setPending(false)
            setError('')
            selected = message.id
            preferred.set(search, selected)
            setActive(selected)
            term.reset()
            term.options.disableStdin = message.readOnly
            term.write(message.buffer)
            resize()
            transmit({ type: 'resize', id: selected, cols: term.cols, rows: term.rows })
            term.focus()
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
        selected = ''
        setActive('')
        setSessions([])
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
  }, [project, worker])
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
    catalog,
    connected,
    error,
    pending,
    start,
    send: (packet: Record<string, unknown>) => send.current(packet),
    selection: () => display.current?.getSelection(),
  }
}
