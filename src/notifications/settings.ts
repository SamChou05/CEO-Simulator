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

export function watchAlerts(refresh: (optInChanged?: boolean) => void) {
  const update = () => refresh()
  function external(event: StorageEvent) {
    if (!event.key || Object.values(keys).includes(event.key))
      refresh(!event.key || event.key === keys.enabled)
  }
  changes.addEventListener('change', update)
  window.addEventListener('storage', external)
  window.addEventListener('focus', update)
  return () => {
    changes.removeEventListener('change', update)
    window.removeEventListener('storage', external)
    window.removeEventListener('focus', update)
  }
}

export function useAlertSettings() {
  const [settings, setSettings] = useState(readAlerts)
  const [notice, setNotice] = useState('')
  const [pending, setPending] = useState(false)
  const prompt = useRef<symbol | undefined>(undefined)
  useLayoutEffect(() => {
    const stop = watchAlerts((optInChanged) => {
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
