// A saved Fit should adapt as agents join or the inspector is resized.
export type MapZoom = number | 'fit'
export const mapZoomKey = (visitKey: string) => visitKey + ':zoom'

export function validMapZoom(value: unknown): value is MapZoom {
  return (
    value === 'fit' || (typeof value === 'number' && Number.isInteger(value) && value >= 20 && value <= 200)
  )
}

export function readMapZoom(visitKey: string): MapZoom {
  const raw = localStorage.getItem(mapZoomKey(visitKey))
  const value = raw === 'fit' ? raw : Number(raw)
  return validMapZoom(value) ? value : 100
}

export function writeMapZoom(visitKey: string, zoom: MapZoom) {
  const key = mapZoomKey(visitKey)
  if (zoom === 100) localStorage.removeItem(key)
  else localStorage.setItem(key, String(zoom))
  window.dispatchEvent(new CustomEvent('relay:map-zoom', { detail: key }))
}
