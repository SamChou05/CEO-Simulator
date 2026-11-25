import { useEffect, useMemo, useState, useSyncExternalStore } from 'react'
import { digest } from '../digest'
import type { Project } from '../types'

type Group = 'pins' | 'recent'
export type LinePin = { path: string; start: number; end: number; hash: string }
export const pinLimit = 8
const limits = { pins: pinLimit, recent: 6 }
const memory = new Map<string, string>()
const listeners = new Set<() => void>()

// A truncated label or detached HEAD can identify different checkouts.
export function stableFileBranch(branch?: string): branch is string {
  return !!branch && branch.length < 256 && !/^[0-9a-f]{8}$/.test(branch)
}

// Persist no checkout locations, branch names, source or previews. The server
// checkout ID is bound to one process and is still required for every read.
export function fileScope(p: Project, worker: string, list: { branch: string; checkoutId: string }) {
  const cwd = worker ? p.workers.find((w) => w.id === worker)?.cwd : p.cwd
  const branch = list.branch
  const ambiguous = !stableFileBranch(branch) || (!p.demo && !cwd)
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

export function sameRange(a: LinePin, b: Omit<LinePin, 'hash'>) {
  return a.path === b.path && a.start === b.start && a.end === b.end
}

export function restoredLines(raw: string): LinePin[] {
  if (!raw || raw.length > 65536) return []
  try {
    const items = JSON.parse(raw)
    if (!Array.isArray(items)) return []
    const pins: LinePin[] = []
    for (const item of items) {
      if (!item || !relativeFile(item.path)) continue
      const { path, start, end, hash } = item
      if (
        !Number.isSafeInteger(start) ||
        !Number.isSafeInteger(end) ||
        start < 1 ||
        end < start ||
        typeof hash !== 'string' ||
        !/^[a-f0-9]{64}$/.test(hash) ||
        pins.some((pin) => sameRange(pin, item))
      )
        continue
      pins.push({ path, start, end, hash })
      if (pins.length === pinLimit) break
    }
    return pins
  } catch {
    return []
  }
}

export function subscribeShortcuts(refresh: () => void) {
  listeners.add(refresh)
  window.addEventListener('storage', refresh)
  return () => {
    listeners.delete(refresh)
    window.removeEventListener('storage', refresh)
  }
}

function storageFor(group: Group | 'lines', scope?: string) {
  const key = scope && 'relay:files:' + group + ':v1:' + scope
  const storage = () => (group === 'recent' ? sessionStorage : localStorage)
  function read() {
    if (!key) return ''
    if (memory.has(key)) return memory.get(key)!
    try {
      return storage().getItem(key) || ''
    } catch {
      return ''
    }
  }
  function save(items: string[] | LinePin[]) {
    if (!key) return
    const value = items.length ? JSON.stringify(items) : ''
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
  return { read, save, temporary: !!key && memory.has(key) }
}

export function readPins(scope: string) {
  return {
    paths: restoredFiles(storageFor('pins', scope).read(), 'pins'),
    lines: restoredLines(storageFor('lines', scope).read()),
  }
}

function usePaths(group: Group, scope?: string) {
  const { read, save, temporary } = storageFor(group, scope)
  const raw = useSyncExternalStore(subscribeShortcuts, read)
  const paths = useMemo(() => restoredFiles(raw, group), [raw, group])
  function change(path: string, add: boolean) {
    if (!scope || !relativeFile(path)) return
    const next = restoredFiles(read(), group).filter((p) => p !== path)
    if (add) {
      if (group === 'pins' && next.length >= pinLimit) return
      next.unshift(path)
    }
    save(next.slice(0, limits[group]))
  }
  return { paths, change, temporary }
}

function useLines(scope?: string) {
  const { read, save, temporary } = storageFor('lines', scope)
  const raw = useSyncExternalStore(subscribeShortcuts, read)
  const items = useMemo(() => restoredLines(raw), [raw])
  function change(item: LinePin, add: boolean) {
    const current = restoredLines(read())
    if (add) {
      if (current.length < pinLimit && !current.some((pin) => sameRange(pin, item))) save([item, ...current])
    } else save(current.filter((pin) => !sameRange(pin, item) || pin.hash !== item.hash))
  }
  return { items, change, temporary }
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
  const lines = useLines(key)
  return { ready: !!key, pins, recent, lines }
}
