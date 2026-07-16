import { lstatSync } from 'node:fs'
import { join, sep } from 'node:path'
import { git } from './git.mjs'

// --no-renames represents a move as both the old path's absence and the
// new path's presence. NUL framing preserves whitespace and unusual names.
export async function changedPaths(cwd, base, head) {
  const output = await git(cwd, [
    '--no-replace-objects',
    'diff',
    '--no-ext-diff',
    '--no-textconv',
    '--no-color',
    '--no-renames',
    '--ignore-submodules=none',
    '--raw',
    '--no-abbrev',
    '-z',
    base,
    head,
    '--',
  ])
  const parts = output.split('\0')
  const paths = new Map()
  if (parts.pop() !== '' || parts.length % 2) throw new Error('Incomplete Git file evidence.')
  for (let i = 0; i < parts.length; i += 2) {
    const path = parts[i + 1]
    const metadata = /^:[0-7]{6} ([0-7]{6}) [0-9a-f]+ [0-9a-f]+ [ADMT]$/.exec(parts[i])
    if (!metadata || paths.has(path)) throw new Error('Ambiguous Git file evidence.')
    if (
      path.includes('\uFFFD') ||
      path.split('/').some((part) => !part || part === '.' || part === '..' || part.includes(sep))
    )
      throw new Error('Cannot verify a filename with ambiguous encoding.')
    paths.set(path, metadata[1])
  }
  return paths
}

// A file replaced by a directory is listed as a deletion and additions
// underneath it. Only accept a directory if that same commit requires it.
export function addFootprint(modes, paths) {
  for (const [path, mode] of paths) {
    if (mode === '000000') continue
    for (let i = path.indexOf('/'); i > 0; i = path.indexOf('/', i + 1)) {
      const parent = path.slice(0, i)
      if (paths.get(parent) === '000000') paths.set(parent, '040000')
    }
  }
  for (const [path, mode] of paths) {
    if (modes.has(path) && modes.get(path) !== mode)
      throw new Error('Conflicting required file types for ' + path + '.')
    modes.set(path, mode)
  }
}

// Git status can omit ignored resurrected files or executable-bit drift
// with core.fileMode=false. Check path types and owner execute permission
// directly, without following links. Bound synchronous work at dispatch.
export function checkoutIssue({ cwd, modes, stamps }) {
  const directories = new Set()
  let remaining = 8192
  for (const [path, mode] of modes) {
    const parts = path.split('/')
    let location = cwd
    let stat
    for (const [index, part] of parts.entries()) {
      location = join(location, part)
      const parent = index < parts.length - 1
      if (parent && directories.has(location)) continue
      if (!remaining--)
        return 'Too many prerequisite paths to verify. Split the producing assignment and recheck.'
      try {
        stat = lstatSync(location, { throwIfNoEntry: false, bigint: true })
      } catch {
        return 'Cannot inspect ' + path + '. Check access to the target checkout and recheck.'
      }
      if (!stat) break
      if (parent) {
        // Replacing a directory with a tracked file removes its contents.
        if (
          mode === '000000' &&
          stat.isFile() &&
          ['100644', '100755'].includes(modes.get(parts.slice(0, index + 1).join('/')))
        ) {
          stat = undefined
          break
        }
        if (!stat.isDirectory())
          return 'An ancestor of ' + path + ' is not a directory. Review the checkout and recheck.'
        directories.add(location)
      }
    }
    if (mode === '000000') {
      if (stat)
        return (
          path +
          ' was deleted by the prerequisite but still exists on disk. Inspect ignored files and recheck.'
        )
      continue
    }
    if (!stat) return path + ' is missing on disk. Restore the required path and recheck.'
    if (mode === '040000') {
      if (!stat.isDirectory()) return path + ' must be a directory. Restore it and recheck.'
      continue
    }
    if (mode === '120000') {
      if (!stat.isSymbolicLink()) return path + ' must be a symbolic link. Restore it and recheck.'
    } else {
      if (!['100644', '100755'].includes(mode))
        return 'Unsupported Git file type at ' + path + '. Review this handoff manually.'
      if (!stat.isFile()) return path + ' must be a regular file. Restore it and recheck.'
      if (!!(stat.mode & 0o100n) !== (mode === '100755'))
        return path + ' has different executable permissions on disk. Restore the committed mode and recheck.'
    }
    // An index entry can become assume-unchanged during thread binding.
    // Treat even a same-size rewrite as uncertain until the next check.
    const stamp = [stat.dev, stat.ino, stat.size, stat.ctimeNs, stat.mtimeNs].join(':')
    if (stamps.has(path) && stamps.get(path) !== stamp)
      return path + ' changed during verification. Review the checkout and recheck.'
    stamps.set(path, stamp)
  }
}
