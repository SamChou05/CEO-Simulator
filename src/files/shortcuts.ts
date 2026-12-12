import { useEffect, useMemo, useState, useSyncExternalStore } from 'react'
import { digest } from '../digest'
import type { Project } from '../types'

type Group = 'pins' | 'recent'
export const pinLimit = 8
const limits = { pins: pinLimit, recent: 6 }
const memory = new Map<string, string>()
const listeners = new Set<() => void>()

// Persist no checkout locations, branch names, source or previews. The server
// checkout ID is bound to one process and is still required for every read.
export function fileScope(p: Project, worker: string, list: { branch: string; checkoutId: string }) {
  const cwd = worker ? p.workers.find((w) => w.id === worker)?.cwd : p.cwd
  const branch = list.branch
  // A truncated label or detached HEAD can identify different checkouts.
  const ambiguous = !branch || branch.length >= 256 || /^[0-9a-f]{8}$/.test(branch) || (!p.demo && !cwd)
  return JSON.stringify([p.id, !!p.demo, p.cwd, worker, cwd, branch, ambiguous ? list.checkoutId : null])
}

// The server is authoritative at every open. Reject sensitive-looking
// shortcuts locally too, before displaying names from browser storage.
const privateNames = [
  /^(?:\.git|git~1|\.ssh|\.gnupg|\.aws|\.azure|\.kube|\.docker|\.config|\.relay|\.codex|\.direnv|\.vault)$/,
  /^\.(?:npmrc|yarnrc|pnpmrc|pypirc|netrc|authinfo|htpasswd|sentryclirc|git-credentials|gitconfig|token)(?:$|[._~-])/,
  /^(?:id_(?:rsa|dsa|ecdsa|ed25519|xmss)|auth\.json|kubeconfig|workspace\.sqlite)(?:$|[._~-])/,
  /(?:^|[._-])(?:secrets?|credentials?|service[-_]?account(?:[-_]?key)?|private[-_]?key|passwords?)(?:$|[._~-])/,
  /\.(?:env(?:rc)?|pem|key|p8|p12|pfx|ppk|pkcs8|jks|keystore|kdbx|gpg|asc|ovpn|tfstate|tfvars)(?:$|[._~-])/,
  /^(?:api[-_]?keys?|(?:access[-_]?)?tokens?)\.(?:txt|json|ya?ml|toml|ini|conf)$/,
  /(?:gh[pousr]_|github_pat_|glpat-|sk-(?:proj-|ant-)?|sk_live_|xox[baprs]-|aiza|akia|asia)[a-z0-9_-]{16,}/,
]

// Keep literal Git paths. Never normalize or repair a different path.
export function relativeFile(value: unknown): value is string {
  if (
    typeof value !== 'string' ||
    !value ||
    value.length > 4096 ||
    /^[a-z]:|[\\\p{Cc}\p{Cs}\p{Bidi_Control}\u2028\u2029\ufffd]/iu.test(value) ||
    new TextEncoder().encode(value).length > 4096
  )
    return false
  return value.split('/').every((part) => {
    const name = part
      .normalize('NFKC')
      .toLowerCase()
      .replace(/\p{Cf}/gu, '')
      .replace(/[ .]+$/, '')
    return !!name && !privateNames.some((rule) => rule.test(name))
  })
}

export function restoredFiles(raw: string, group: Group): string[] {
  if (!raw || raw.length > 65536) return []
  try {
    const items = JSON.parse(raw)
    if (Array.isArray(items)) {
      const paths = new Set<string>()
      for (const item of items) {
        if (relativeFile(item)) paths.add(item)
        if (paths.size === limits[group]) break
      }
      return [...paths]
    }
  } catch {
    // A malformed preference should not block browsing.
  }
  return []
}

function subscribe(refresh: () => void) {
  listeners.add(refresh)
  window.addEventListener('storage', refresh)
  return () => {
    listeners.delete(refresh)
    window.removeEventListener('storage', refresh)
  }
}

function usePaths(group: Group, scope?: string) {
  const key = scope && 'relay:files:' + group + ':v1:' + scope
  const storage = () => (group === 'pins' ? localStorage : sessionStorage)
  function read() {
    if (!key) return ''
    if (memory.has(key)) return memory.get(key)!
    try {
      return storage().getItem(key) || ''
    } catch {
      return ''
    }
  }
  const raw = useSyncExternalStore(subscribe, read)
  const paths = useMemo(() => restoredFiles(raw, group), [raw, group])
  function change(path: string, add: boolean) {
    if (!key || !relativeFile(path)) return
    const current = restoredFiles(read(), group)
    const next = current.filter((p) => p !== path)
    if (add) {
      if (group === 'pins' && next.length >= pinLimit) return
      next.unshift(path)
    }
    const value = next.length ? JSON.stringify(next.slice(0, limits[group])) : ''
    try {
      // After a failed write don't overwrite newer edits made in another tab.
      if (memory.has(key)) memory.set(key, value)
      else if (value) storage().setItem(key, value)
      else storage().removeItem(key)
    } catch {
      // Keep navigation usable, including across modal and checkout switches.
      if (!memory.has(key) && memory.size >= 64) memory.delete(memory.keys().next().value!)
      memory.set(key, value)
    }
    listeners.forEach((refresh) => refresh())
  }
  return { paths, change, temporary: !!key && memory.has(key) }
}

export function useFileShortcuts(p: Project, worker: string, list?: { branch: string; checkoutId: string }) {
  const scope = list && fileScope(p, worker, list)
  const fallback = list?.checkoutId
  const [identity, setIdentity] = useState<{ scope: string; key: string; fallback: string }>()
  useEffect(() => {
    if (!scope || !fallback) return
    let active = true
    // Without Web Crypto fall back to the server's opaque, session-bound ID.
    digest(scope)
      .catch(() => fallback)
      .then((key) => {
        if (active) setIdentity({ scope, key, fallback })
      })
    return () => {
      active = false
    }
  }, [scope, fallback])
  const key = scope && identity?.scope === scope && identity.fallback === fallback ? identity.key : undefined
  const pins = usePaths('pins', key)
  const recent = usePaths('recent', key)
  return { ready: !!key, pins, recent }
}
