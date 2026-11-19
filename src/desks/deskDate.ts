import { useEffect, useState } from 'react'
import { localDate } from './types'

// Calendar days run between local midnights, including days with a DST change.
export function useToday() {
  const [today, setToday] = useState(() => localDate())
  useEffect(() => {
    let timer: number
    function refresh() {
      window.clearTimeout(timer)
      const now = new Date()
      const midnight = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1)
      setToday(localDate(now))
      timer = window.setTimeout(refresh, midnight.getTime() - now.getTime())
    }
    refresh()
    window.addEventListener('focus', refresh)
    document.addEventListener('visibilitychange', refresh)
    return () => {
      window.clearTimeout(timer)
      window.removeEventListener('focus', refresh)
      document.removeEventListener('visibilitychange', refresh)
    }
  }, [])
  return today
}
