import { useSyncExternalStore } from 'react'

// This preference affects where Terminal opens. Shells, selections, checkout
// paths and whether Terminal is open are deliberately absent from layouts.
export type TerminalDockPrefs = { dock: boolean; height?: number }
export const terminalHeight = { min: 236, max: 640 }
export function canDockTerminal(width: number, height: number) {
  return width >= 900 && height >= 620
}

const key = 'relay:terminal-dock:v1'
const changed = 'relay:terminal-dock'
const initial = { dock: false }
let temporary: TerminalDockPrefs | undefined

export function validTerminalDock(value: unknown): value is TerminalDockPrefs {
  const prefs = value as TerminalDockPrefs | undefined
  return (
    typeof prefs?.dock === 'boolean' &&
    Object.keys(prefs).every((k) => k === 'dock' || k === 'height') &&
    (prefs.height === undefined ||
      (Number.isInteger(prefs.height) &&
        prefs.height >= terminalHeight.min &&
        prefs.height <= terminalHeight.max))
  )
}

function current() {
  if (temporary) return JSON.stringify(temporary)
  try {
    return localStorage.getItem(key)
  } catch {
    return null
  }
}

function parse(text: string | null): TerminalDockPrefs {
  try {
    const value: unknown = JSON.parse(text ?? 'null')
    if (validTerminalDock(value)) return value
  } catch {
    // An invalid value must never opt a user into docking.
  }
  return initial
}

export function readTerminalDock() {
  return parse(current())
}

export function writeTerminalDock(value: TerminalDockPrefs) {
  try {
    localStorage.setItem(key, JSON.stringify(value))
    temporary = undefined
  } catch {
    temporary = value
  }
  window.dispatchEvent(new Event(changed))
}

function change(patch: Partial<TerminalDockPrefs>) {
  writeTerminalDock({ ...readTerminalDock(), ...patch })
}

function subscribe(refresh: () => void) {
  const storage = (event: StorageEvent) => {
    if (!event.key || event.key === key) {
      temporary = undefined
      refresh()
    }
  }
  window.addEventListener('storage', storage)
  window.addEventListener(changed, refresh)
  return () => {
    window.removeEventListener('storage', storage)
    window.removeEventListener(changed, refresh)
  }
}

export function useTerminalDock() {
  const value = useSyncExternalStore(subscribe, current)
  return { ...parse(value), change }
}
