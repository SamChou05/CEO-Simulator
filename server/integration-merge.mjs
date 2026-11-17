import { execFile } from 'node:child_process'
import { mkdtemp, rm } from 'node:fs/promises'
import { devNull, tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { privateText } from './files/private.mjs'
import { git, gitEnvironment } from './git.mjs'

const run = promisify(execFile)
const limit = 256 * 1024
const markers = /^[ \t]*(?:<{7}|={7}|>{7}|\|{7})/m
const unsafe = /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f\ufffd\u202a-\u202e\u2066-\u2069]|\r(?!\n)/

export function validateDiff(diff) {
  if (
    !diff ||
    Buffer.byteLength(diff) > limit ||
    unsafe.test(diff) ||
    /^Binary files /m.test(diff) ||
    /^\+[ \t]*(?:<{7}|={7}|>{7}|\|{7})/m.test(diff) ||
    privateText(diff.replace(/^[+ -]/gm, ''))
  )
    throw new Error()
}

function oid(raw) {
  if (!/^(?:[0-9a-f]{40}|[0-9a-f]{64})\n?$/.test(raw)) throw new Error()
  return raw.trim()
}

function validateText(text) {
  if (
    typeof text !== 'string' ||
    !text.isWellFormed() ||
    !text.trim() ||
    Buffer.byteLength(text) > 65536 ||
    text.includes('\r') ||
    unsafe.test(text) ||
    privateText(text)
  )
    throw new Error()
}

// A disposable bare database reads the real objects but has no project hooks,
// configuration, merge drivers, worktree or shared index. Only the approved
// tree's missing objects are exported. Cancellation leaves no Git objects.
function sandbox(cwd, objects) {
  const env = {
    ...gitEnvironment(),
    GIT_ALTERNATE_OBJECT_DIRECTORIES: JSON.stringify(objects),
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_CONFIG_GLOBAL: devNull,
    GIT_ATTR_NOSYSTEM: '1',
  }
  return async (args, stdin, binary = false) => {
    const proc = run(
      'git',
      [
        '--no-pager',
        '--no-replace-objects',
        '-c',
        'core.hooksPath=' + devNull,
        '-c',
        'core.commitGraph=false',
        '-c',
        'core.attributesFile=' + devNull,
        ...args,
      ],
      {
        cwd,
        env,
        timeout: 20000,
        encoding: binary ? 'buffer' : 'utf8',
        maxBuffer: binary ? 8 * 1024 * 1024 : limit + 1,
      },
    )
    proc.child.stdin.on('error', () => {})
    proc.child.stdin.end(stdin)
    try {
      const { stdout } = await proc
      return stdout
    } catch (error) {
      // merge-tree exits 1 for conflicts. Require explicit conflict records.
      if (args[0] === 'merge-tree' && error.code === 1 && error.stdout?.split('\0')[1]) return error.stdout
      throw error
    }
  }
}

async function resolveFiles(exec, result, paths, modes, tree, resolutions) {
  if (paths.length > 12 || new Set(paths).size !== paths.length) throw new Error()
  const conflicts = []
  let remaining = limit
  for (const path of paths) {
    if (!result.overlaps.includes(path)) throw new Error()
    const raw = await exec(['cat-file', 'blob', tree + ':' + path])
    validateText(raw)
    const start = '<<<<<<< ' + result.target.revision + '\n'
    const end = '>>>>>>> ' + result.source.revision + '\n'
    if (!raw.includes(start) || !raw.includes(end)) throw new Error()
    const text = raw.replaceAll(start, '<<<<<<< Destination\n').replaceAll(end, '>>>>>>> Incoming\n')
    remaining -= Buffer.byteLength(text)
    if (remaining < 0) throw new Error()
    conflicts.push({ path, text })
  }
  if (resolutions === undefined) {
    result.conflicts = conflicts
    result.reason = 'Resolve each text conflict manually, then review the combined changes.'
    return
  }
  if (!Array.isArray(resolutions) || resolutions.length !== paths.length) throw new Error()
  let entries = ''
  await exec(['read-tree', tree])
  for (const [index, path] of paths.entries()) {
    const file = resolutions[index]
    if (!file || file.path !== path || Object.keys(file).length !== 2) throw new Error()
    validateText(file.text)
    if (markers.test(file.text)) throw new Error()
    const blob = oid(await exec(['hash-object', '-w', '--stdin'], file.text))
    entries += modes.get(path) + ' ' + blob + '\t' + path + '\0'
  }
  await exec(['update-index', '-z', '--index-info'], entries)
  result.resolved = paths
  return oid(await exec(['write-tree']))
}

export async function previewMerge(cwd, result, modes, resolutions, publish) {
  const a = result.target.revision
  const b = result.source.revision
  const objects = (await git(cwd, ['rev-parse', '--path-format=absolute', '--git-path', 'objects'])).trimEnd()
  const dir = await mkdtemp(join(tmpdir(), 'relay-merge-'))
  try {
    const exec = sandbox(dir, objects)
    await exec([
      'init',
      '--bare',
      '-q',
      '--template=',
      '--object-format=' + (a.length === 64 ? 'sha256' : 'sha1'),
      '.',
    ])
    if ((await exec(['merge-base', '--all', a, b])) !== result.base + '\n') throw new Error()
    const fields = (
      await exec(['merge-tree', '--write-tree', '--name-only', '--no-messages', '-z', a, b])
    ).split('\0')
    if (fields.pop() !== '') throw new Error()
    let tree = oid(fields.shift())
    if (fields.length) {
      tree = await resolveFiles(exec, result, fields, modes, tree, resolutions)
      if (!tree) return
    } else if (resolutions !== undefined) throw new Error()

    const flags = ['diff', '--no-ext-diff', '--no-textconv', '--no-color', '--no-renames']
    const changed = (await exec([...flags, '--name-only', '-z', a, tree, '--'])).split('\0')
    if (
      changed.pop() !== '' ||
      !changed.every((name) => result.files.includes(name)) ||
      result.resolved?.some((path) => !changed.includes(path))
    )
      throw new Error()
    // Show exactly what approval will write, plus the cumulative changes in
    // overlapping files. Never include unrelated destination-only content.
    const patch = [...flags, '--src-prefix=a/', '--dst-prefix=b/']
    result.combinedDiff = await exec([...patch, a, tree, '--'])
    validateDiff(result.combinedDiff)
    if (result.overlaps.length) {
      result.overlapDiff = await exec([...patch, result.base, tree, '--', ...result.overlaps])
      if (result.overlapDiff) validateDiff(result.overlapDiff)
      else throw new Error()
    }
    result.tree = tree
    if (publish)
      return await exec(['pack-objects', '--stdout', '--revs'], [tree, '^' + a, '^' + b, ''].join('\n'), true)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}

export async function commitMerge({ target, source, result, pack }) {
  await git(target.cwd, ['--no-replace-objects', 'unpack-objects', '-q'], undefined, pack)
  return oid(
    await git(target.cwd, [
      '--no-replace-objects',
      '-c',
      'user.useConfigOnly=true',
      'commit-tree',
      result.tree,
      '-p',
      target.revision,
      '-p',
      source.revision,
      '-m',
      'Merge reviewed Relay prerequisite ' + source.revision.slice(0, 12),
    ]),
  )
}
