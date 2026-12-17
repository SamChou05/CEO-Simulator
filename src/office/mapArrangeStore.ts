export type MapPosition = { id: string; x: number; y: number; rows?: number; columns?: number; flow?: true }

// The visit key includes the project, demo status and, when filtered, the
// mission launch. Use local storage so positions outlive the current tab.
export const mapArrangeKey = (visitKey: string) => visitKey + ':positions'

export function validMapPosition(value: unknown): value is MapPosition {
  const p = value as MapPosition | null
  return (
    typeof p?.id === 'string' &&
    !!p.id &&
    Number.isFinite(p.x) &&
    p.x >= 0 &&
    p.x <= 1 &&
    Number.isFinite(p.y) &&
    p.y >= 0 &&
    p.y <= 1 &&
    (p.rows === undefined || (Number.isSafeInteger(p.rows) && p.rows > 0)) &&
    (p.columns === undefined || (Number.isSafeInteger(p.columns) && p.columns > 0)) &&
    (p.flow === undefined || (p.flow === true && !!p.rows && !!p.columns))
  )
}

export function readMapArrangement(visitKey: string): MapPosition[] {
  const raw = localStorage.getItem(mapArrangeKey(visitKey))
  if (!raw) return []
  try {
    const saved = JSON.parse(raw)
    if (Array.isArray(saved) && saved.every(validMapPosition)) return saved
  } catch {
    // Fall back to automatic placement for damaged preferences.
  }
  return []
}

export function writeMapArrangement(visitKey: string, positions: MapPosition[]) {
  const key = mapArrangeKey(visitKey)
  if (positions.length) localStorage.setItem(key, JSON.stringify(positions))
  else localStorage.removeItem(key)
  window.dispatchEvent(new CustomEvent('relay:map-layout', { detail: key }))
}
