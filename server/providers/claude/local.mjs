import { accessSync, constants, lstatSync, mkdirSync, realpathSync, statSync } from 'node:fs'
import { dirname, isAbsolute, join } from 'node:path'

// Do not search PATH, which can include the current project or node_modules/.bin.
export function localClaude(home, override) {
  const paths =
    override !== undefined
      ? [override]
      : [join(home, '.local/bin/claude'), '/opt/homebrew/bin/claude', '/usr/local/bin/claude']
  for (const path of paths) {
    if (!isAbsolute(path)) break
    try {
      const executable = realpathSync.native(path)
      const stat = statSync(executable, { bigint: true })
      if (!stat.isFile() || stat.mode & 0o022n || ![0n, BigInt(process.getuid())].includes(stat.uid)) break
      accessSync(executable, constants.X_OK)
      // The native installer lives under HOME, which may track dotfiles.
      outsideGit(executable, home)
      return { executable, identity: [stat.dev, stat.ino, stat.ctimeNs].join(':') }
    } catch (error) {
      if (error.code !== 'ENOENT') break
    }
  }
}

function outsideGit(path, stop) {
  for (let parent = dirname(path); ; parent = dirname(parent)) {
    if (parent === stop) break
    if (lstatSync(join(parent, '.git'), { throwIfNoEntry: false })) throw new Error('Use a path outside Git.')
    if (parent === dirname(parent)) break
  }
}

export function privateFolder(parent, name) {
  const path = join(parent, name)
  outsideGit(path)
  if (!lstatSync(path, { throwIfNoEntry: false })) mkdirSync(path, { mode: 0o700 })
  const stat = lstatSync(path)
  if (
    !stat.isDirectory() ||
    stat.uid !== process.getuid() ||
    stat.mode & 0o077 ||
    realpathSync.native(path) !== path ||
    lstatSync(join(path, '.git'), { throwIfNoEntry: false })
  )
    throw new Error('Use a private directory outside Git with mode 0700.')
  return path
}
