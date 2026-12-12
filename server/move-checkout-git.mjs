import { lstat } from 'node:fs/promises'
import { isDeepStrictEqual } from 'node:util'
import { inspectCheckout } from './checks/checkout.mjs'
import { git } from './git.mjs'

const history = (cwd, args) =>
  git(cwd, ['--no-replace-objects', '-c', 'core.commitGraph=false', ...args], 8192)

// Legacy grafts can invent parent links even with replacement refs disabled.
// A shallow boundary can hide a real ancestor but cannot create a new one.
async function historyScope(cwd) {
  const output = await history(cwd, [
    'rev-parse',
    '--is-shallow-repository',
    '--path-format=absolute',
    '--git-path',
    'info/grafts',
  ])
  const [shallow, grafts] = output.split('\n')
  if (!['true', 'false'].includes(shallow) || !grafts || output !== shallow + '\n' + grafts + '\n')
    throw new Error()
  const grafted = await lstat(grafts).catch((error) => {
    if (error.code !== 'ENOENT') throw error
  })
  if (grafted) throw new Error()
  return shallow === 'true'
}

async function inclusion(cwd, base, head, shallow) {
  if (base === head) return 'included'
  if (typeof base !== 'string' || base.length !== head.length || !/^[a-f0-9]+$/.test(base)) return 'unknown'
  try {
    if ((await history(cwd, ['cat-file', '-t', base])) !== 'commit\n') return 'unknown'
    // The range head..base is empty exactly when head includes base. Unlike
    // merge-base, this also distinguishes unrelated histories from Git errors.
    const first = await history(cwd, ['rev-list', '--max-count=1', base, '^' + head, '--'])
    if (!first) return 'included'
    if (!shallow && first === base + '\n') return 'missing'
  } catch {
    // Missing objects and unreadable history are not proof of absence.
  }
  return 'unknown'
}

function observation({ branch, revision, dirty }) {
  return { branch, revision, dirty }
}

export async function compareCheckouts(root, sourceCwd, targetCwd, recorded) {
  const inspect = () => Promise.all([sourceCwd, targetCwd].map((cwd) => inspectCheckout(root, cwd)))
  try {
    if (sourceCwd === targetCwd) throw new Error()
    const [source, target] = await inspect()
    const shallow = await historyScope(targetCwd)
    const check = (revision) => inclusion(targetCwd, revision, target.revision, shallow)
    const current = check(source.revision)
    const [sourceInTarget, recordedInTarget] = await Promise.all([
      current,
      recorded?.revision === source.revision ? current : check(recorded?.revision),
    ])
    if (shallow !== (await historyScope(targetCwd)) || !isDeepStrictEqual([source, target], await inspect()))
      throw new Error()
    return { source: observation(source), target: observation(target), recordedInTarget, sourceInTarget }
  } catch {
    throw new Error('Could not verify both project checkouts. Check their branches and try again.')
  }
}
