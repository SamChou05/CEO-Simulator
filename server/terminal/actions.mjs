import { createHash } from 'node:crypto'
import { constants } from 'node:fs'
import { open } from 'node:fs/promises'
import { join } from 'node:path'

// Only read small, regular files in the root of the selected checkout.
// A preview never executes project code, including package manager hooks.
async function config(cwd, file) {
  let handle
  try {
    handle = await open(join(cwd, file), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    const stat = await handle.stat()
    if (!stat.isFile() || stat.size > 512 * 1024) throw new Error('Expected a regular file under 512 KiB')
    const json = JSON.parse(await handle.readFile('utf8'))
    if (!json || typeof json !== 'object' || Array.isArray(json)) throw new Error('Expected a JSON object')
    return json
  } catch (error) {
    if (error.code === 'ENOENT') return {}
    throw new Error('Could not read ' + file + '. Check the file and its JSON syntax.')
  } finally {
    await handle?.close()
  }
}

export async function actionCatalog(cwd) {
  const actions = [],
    warnings = []
  for (const source of ['relay.json', 'package.json']) {
    try {
      const manifest = await config(cwd, source)
      const scripts = source === 'relay.json' ? manifest.actions : manifest.scripts
      if (scripts === undefined) continue
      if (!scripts || typeof scripts !== 'object' || Array.isArray(scripts))
        throw new Error('Invalid actions in ' + source)
      for (const [name, command] of Object.entries(scripts)) {
        if (actions.length >= 100) break
        if (
          !/^[a-zA-Z0-9][a-zA-Z0-9:_.-]{0,79}$/.test(name) ||
          typeof command !== 'string' ||
          !command.trim() ||
          command.length > 8000 ||
          command.includes('\0')
        )
          continue
        const packageAction = source === 'package.json'
        const steps = packageAction
          ? ['pre' + name, name, 'post' + name]
              .filter((n) => typeof scripts[n] === 'string')
              .map((n) => ({ name: n, command: scripts[n] }))
          : [{ name, command }]
        const launch = packageAction ? 'npm run ' + name : command
        const fingerprint = createHash('sha256')
          .update(JSON.stringify({ source, name, steps, launch }))
          .digest('hex')
        actions.push({ source, name, launch, steps, fingerprint })
      }
    } catch (error) {
      warnings.push(error.message)
    }
  }
  return { actions, warnings }
}
