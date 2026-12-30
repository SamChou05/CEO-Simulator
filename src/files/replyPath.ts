import { parseLocation } from './location'
import { relativeFile, stableFileBranch } from './shortcuts'
import { threadTarget } from './threadTask'
import { unique } from '../records'
import type { Project } from '../types'

// A rendered snippet can suggest a checkout-relative file, never a command,
// URL, arbitrary absolute path or a request to inspect it in the background.
export function replyPath(input: string, root: string) {
  if (!root || typeof input !== 'string' || input.length > root.length + 258) return
  const address = input.startsWith(root + '/')
    ? input.slice(root.length + 1)
    : input.startsWith('./')
      ? input.slice(2)
      : input
  if (!address || address.length > 256 || !relativeFile(address)) return
  const candidates = parseLocation(address)
  const path = candidates[0]?.path ?? address
  if (!/^[\p{L}\p{M}\p{N}@+._/\[\]-]+$/u.test(path)) return
  // Avoid turning a dotted expression or a package name into a file button.
  const base = path.split('/').at(-1)!
  if (
    !candidates.length &&
    !/^(?:Makefile|Dockerfile|Cargo\.lock|go\.mod|.+\.(?:[cm]?[jt]sx?|jsonc?|mdx?|markdown|txt|sql|ya?ml|toml|html?|css|s[ac]ss|svg|sh|bash|zsh|pyi?|rb|php|rs|go|swift|java|kts?|cc?|cpp|cs|hp{0,2}|vue|svelte|astro|exs?|lua|graphql|proto))$/i.test(
      base,
    )
  )
    return
  return { address, path, candidates }
}

// Anchor a click to the very same agent and working directory. A changed
// model or a new turn need not invalidate the reader.
export function replyCheckout(p: Project, worker?: string) {
  if (p.demo || p.storageHold || p.activityStale) return
  const w = unique(p.workers, worker)
  if (
    !w ||
    w.modules?.sandbox === 'no-checkout' ||
    w.archived ||
    w.provider === 'claude' ||
    w.threadAccountMismatch
  )
    return
  const cwd = w.cwd || p.cwd
  const branch = w.cwd ? w.branch : p.branch
  const target = threadTarget(p, worker)
  if (!cwd || !stableFileBranch(branch) || !target) return
  return { root: cwd, branch, target, source: w.cwd ? w.id : '' }
}
