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
    // Bound the read even if the file grows between inspection and parsing.
    const bytes = Buffer.alloc(stat.size + 1)
    const { bytesRead } = await handle.read(bytes)
    if (bytesRead !== stat.size) throw new Error('File changed during review')
    const json = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(0, bytesRead)))
    if (!json || typeof json !== 'object' || Array.isArray(json)) throw new Error('Expected a JSON object')
    return { json, digest: createHash('sha256').update(bytes.subarray(0, bytesRead)).digest('hex') }
  } catch (error) {
    if (error.code === 'ENOENT') return { json: {}, digest: null }
    throw new Error('Could not read ' + file + '. Check the file and its JSON syntax.')
  } finally {
    await handle?.close()
  }
}

const purposes = new Set(['setup', 'dev', 'check', 'cleanup'])
const actionName = /^[a-zA-Z0-9][a-zA-Z0-9:_.-]{0,79}$/

function relayVersion(manifest) {
  if (manifest.version === undefined) return
  if (manifest.version !== 1)
    throw new Error('Unsupported relay.json version. Use version 1 or omit version for string actions.')
  if (Object.keys(manifest).some((key) => key !== 'version' && key !== 'actions'))
    throw new Error('Version 1 of relay.json accepts only version and actions at the top level.')
  return 1
}

const hiddenControls = /[\x00-\x08\x0b-\x1f\x7f-\x9f\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/u

function parseAction(value, version) {
  const legacy = typeof value === 'string'
  const command = legacy ? value : value?.command
  if (typeof command !== 'string' || !command.trim() || command.length > 8000 || command.includes('\0'))
    return
  if (legacy) return { command }
  if (version !== 1 || Object.keys(value).some((k) => !['command', 'purpose', 'description'].includes(k)))
    return

  const { purpose, description } = value
  if (!purposes.has(purpose)) return
  // Preserve exact shell whitespace, including tabs and line breaks. Reject
  // hidden controls in new descriptors before they enter a review.
  if (hiddenControls.test(command)) return
  if (
    description !== undefined &&
    (typeof description !== 'string' ||
      !description.trim() ||
      description.length > 160 ||
      /[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/u.test(description))
  )
    return
  return description === undefined ? { command, purpose } : { command, purpose, description }
}

function lifecycle(scripts, name) {
  return ['pre' + name, name, 'post' + name]
    .filter((n) => typeof scripts[n] === 'string')
    .map((n) => ({ name: n, command: scripts[n] }))
}

// Expand only literal root scripts, including the documented "npm run check && npm test".
// Never rewrite the shell command or infer steps from arbitrary shell syntax.
function npmSteps(scripts, command) {
  if (!scripts || typeof scripts !== 'object' || Array.isArray(scripts)) return
  const parts = command.split('&&')
  if (parts.length > 8) return
  const steps = []
  for (const part of parts) {
    const match = /^[ \t\n]*npm[ \t]+(?:run(?:-script)?[ \t]+(\S+)|(test|start|stop|restart))[ \t\n]*$/.exec(
      part,
    )
    const name = match?.[1] ?? match?.[2]
    if (!name || !actionName.test(name) || typeof scripts?.[name] !== 'string') return
    steps.push(...lifecycle(scripts, name))
  }
  return steps
}

// Never multiply one large hook into an unbounded preview across a chain.
function reviewable(steps) {
  return (
    steps.every(({ command }) => command.length <= 8000 && !hiddenControls.test(command)) &&
    steps.reduce((size, s) => size + s.command.length, 0) <= 24000
  )
}

export async function actionCatalog(cwd, { checksOnly = false } = {}) {
  const actions = [],
    warnings = []
  let truncated = false
  let skippedHooks = false
  const pkg = await config(cwd, 'package.json').catch((error) => {
    warnings.push(error.message)
  })
  for (const source of ['relay.json', 'package.json']) {
    try {
      const packageAction = source === 'package.json'
      const manifest = packageAction ? pkg?.json : (await config(cwd, source)).json
      if (!manifest) continue
      const version = packageAction ? undefined : relayVersion(manifest)
      const scripts = packageAction ? manifest.scripts : manifest.actions
      if (scripts === undefined && version === undefined) continue
      if (!scripts || typeof scripts !== 'object' || Array.isArray(scripts))
        throw new Error('Invalid actions in ' + source)

      const entries = Object.entries(scripts)
      // Stable ordering reserves the available slots for declared checks first.
      // Unlabeled strings and npm scripts stay in their original relative order.
      if (checksOnly && version === 1)
        entries.sort(([, a], [, b]) => Number(b?.purpose === 'check') - Number(a?.purpose === 'check'))
      let skipped = false
      for (const [name, value] of entries) {
        const entry = parseAction(value, version)
        if (!entry || !actionName.test(name)) {
          skipped = true
          continue
        }
        const { command, ...metadata } = entry
        if (checksOnly && metadata.purpose && metadata.purpose !== 'check') continue
        if (actions.length >= 100) {
          truncated = true
          continue
        }
        const usesNpm = !packageAction && /\bnpm\b/.test(command)
        const npm = packageAction ? lifecycle(scripts, name) : usesNpm && npmSteps(pkg?.json.scripts, command)
        if ((usesNpm && !pkg) || (npm && !reviewable(npm))) {
          skippedHooks = true
          continue
        }
        const steps = npm || [{ name, command }]
        const launch = packageAction ? 'npm run ' + name : command
        // Preserve the four-field identity for ordinary commands and simple npm scripts.
        const identity = { source, name, steps, launch }
        // Legacy launchers and lifecycle hooks can call other npm scripts.
        // Bind the same manifest snapshot used for preview, including ignored files.
        if (usesNpm || (packageAction && steps.some((step) => /\bnpm\b/.test(step.command))))
          identity.packageDigest = pkg.digest
        const fingerprint = createHash('sha256')
          .update(JSON.stringify(metadata.purpose ? { version, ...identity, ...metadata } : identity))
          .digest('hex')
        actions.push({ source, name, launch, steps, fingerprint, ...metadata })
      }
      if (skipped && !packageAction)
        warnings.push(
          'Skipped invalid relay.json actions. Use a command string or a version 1 object with command, purpose (setup, dev, check or cleanup) and an optional one-line description up to 160 characters.',
        )
    } catch (error) {
      warnings.push(error.message)
    }
  }
  if (skippedHooks)
    warnings.push('Skipped actions with unreadable, oversized or invalid npm scripts or hooks.')
  if (truncated)
    warnings.push('Showing the first 100 eligible actions. Review relay.json and package.json for more.')
  return { actions, warnings }
}
