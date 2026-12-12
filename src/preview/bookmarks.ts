import { useMemo } from 'react'
import { useLocalText } from '../localDrafts'
import { validatePreviewUrl } from './url'

function readBookmarks(text: string) {
  if (!text) return []
  try {
    const stored: unknown = JSON.parse(text)
    if (!Array.isArray(stored)) return []
    const urls = new Set<string>()
    for (const entry of stored) {
      if (typeof entry !== 'string') continue
      const result = validatePreviewUrl(entry, window.location.href)
      if ('url' in result) urls.add(result.url)
    }
    return [...urls]
  } catch {
    return []
  }
}

export function useBookmarks(project: string) {
  const { text, setText, temporary } = useLocalText('relay:preview:bookmarks:' + project)
  const urls = useMemo(() => readBookmarks(text), [text])
  function toggle(url: string) {
    const result = validatePreviewUrl(url, window.location.href)
    if ('error' in result) return
    const next = urls.includes(result.url)
      ? urls.filter((saved) => saved !== result.url)
      : [result.url, ...urls]
    setText(next.length ? JSON.stringify(next) : '')
  }
  return { urls, toggle, temporary }
}
