import { useLayoutEffect, useRef, useState } from 'react'

// Keep the old opt-in independent of the new choices. Updating one switch
// must never undo a newer privacy or opt-out change in another tab.
const keys = { enabled: 'relay:alerts', important: 'relay:alerts:important', hidden: 'relay:alerts:hidden' }
const changes = new EventTarget()
type Setting = keyof typeof keys
let muted = false

export function readAlerts() {
  let permission: NotificationPermission | 'unsupported' = 'unsupported'
  try {
    if (typeof Notification === 'function') {
      const status = Notification.permission
      if (
        status === 'granted' ||
        status === 'denied' ||
        (status === 'default' && typeof Notification.requestPermission === 'function')
      )
        permission = status
    }
    return {
      permission,
      enabled: !muted && localStorage.getItem(keys.enabled) === 'on',
      important: localStorage.getItem(keys.important) === 'on',
      hidden: localStorage.getItem(keys.hidden) === 'on',
      muted,
    }
  } catch {
    return { permission, enabled: false, important: true, hidden: true, muted: true }
  }
}

// A project can only narrow the global selection. Use one key per ID so a
// change in a different tab or a renamed checkout can't undo another limit.
const projectPrefix = 'relay:alerts:project:'
const unsaved = new Set<string>()
type Restriction = { enabled?: false; important?: true; hidden?: true }
type AlertChange = { optInChanged?: boolean; project?: string; restriction?: Restriction }

function level(value: string | null) {
  if (value === null) return 'default'
  if (value === 'important' || value === 'off') return value
  return 'unavailable'
}

export function projectLevel(id: string) {
  if (unsaved.has(id)) return 'unavailable'
  try {
    return level(localStorage.getItem(projectPrefix + id))
  } catch {
    return 'unavailable'
  }
}

function limit(choice: ReturnType<typeof projectLevel>): Restriction {
  if (choice === 'default') return {}
  return choice === 'important' ? { important: true } : { enabled: false }
}

export function projectAlerts(id: string, defaults = readAlerts()) {
  if (!defaults.enabled || defaults.permission !== 'granted') return defaults
  return { ...defaults, ...limit(projectLevel(id)) }
}

export function setProjectLevel(id: string, choice: string) {
  try {
    if (choice === 'default') localStorage.removeItem(projectPrefix + id)
    else if (choice === 'important' || choice === 'off') localStorage.setItem(projectPrefix + id, choice)
    else return
    unsaved.delete(id)
  } catch {
    unsaved.add(id)
  }
  changes.dispatchEvent(new Event('change'))
}

export function watchAlerts(refresh: (change: AlertChange) => void) {
  const update = () => refresh({})
  function external(event: StorageEvent) {
    // Storage may already contain a newer value when a suspended tab wakes.
    // Keep each restriction, scoped to the project that changed.
    if (event.key?.startsWith(projectPrefix)) {
      refresh({ project: event.key.slice(projectPrefix.length), restriction: limit(level(event.newValue)) })
      return
    }
    if (event.key && !Object.values(keys).includes(event.key)) return
    const optInChanged = !event.key || event.key === keys.enabled
    const restriction: Restriction = {}
    if (optInChanged && event.newValue !== 'on') restriction.enabled = false
    if (event.key === keys.hidden && event.newValue === 'on') restriction.hidden = true
    if (event.key === keys.important && event.newValue === 'on') restriction.important = true
    refresh({ optInChanged, restriction })
  }
  changes.addEventListener('change', update)
  window.addEventListener('storage', external)
  window.addEventListener('focus', update)
  window.addEventListener('pageshow', update)
  document.addEventListener('visibilitychange', update)
  return () => {
    changes.removeEventListener('change', update)
    window.removeEventListener('storage', external)
    window.removeEventListener('focus', update)
    window.removeEventListener('pageshow', update)
    document.removeEventListener('visibilitychange', update)
  }
}

export function useAlertSettings() {
  const [settings, setSettings] = useState(readAlerts)
  const [notice, setNotice] = useState('')
  const [pending, setPending] = useState(false)
  const prompt = useRef<symbol | undefined>(undefined)
  useLayoutEffect(() => {
    const stop = watchAlerts(({ optInChanged }) => {
      const latest = readAlerts()
      if (optInChanged || latest.enabled) prompt.current = undefined
      setSettings(latest)
    })
    return () => {
      stop()
      prompt.current = undefined
    }
  }, [])

  async function change(key: Setting, next: boolean) {
    setNotice('')
    const { permission } = readAlerts()
    if (key === 'enabled' && next && permission !== 'granted') {
      if (permission !== 'default' || prompt.current) return
      const request = Symbol()
      prompt.current = request
      setPending(true)
      try {
        const before = localStorage.getItem(keys.enabled)
        const decision = await Notification.requestPermission()
        if (prompt.current !== request || localStorage.getItem(keys.enabled) !== before) return
        if (decision !== 'granted') {
          setNotice('Notifications were not enabled.')
          return
        }
      } catch {
        setNotice('This browser could not enable notifications.')
        return
      } finally {
        prompt.current = undefined
        setPending(false)
        setSettings(readAlerts())
      }
    }
    try {
      localStorage.setItem(keys[key], next ? 'on' : 'off')
      if (key === 'enabled') muted = false
    } catch {
      muted = true
    }
    changes.dispatchEvent(new Event('change'))
  }
  return { ...settings, pending, notice, change }
}
