import { noCheckout, withoutCheckout } from '../../server/agent-modules.mjs'
import { hasAccountPool, portablePreset, resolveNames } from './presets.mjs'

/**
 * @typedef {import('../types').Project} Project
 * @typedef {import('../types').Snapshot} Snapshot
 * @typedef {import('./presets.mjs').Preset} Preset
 * @typedef {import('./presets.mjs').DraftRole} DraftRole
 * @typedef {import('./create.mjs').Creation | {status:'found', id:string, error?:never}} Result
 * @typedef {{slot:number,member:DraftRole,result:Result,attemptedName?:string,attemptedAccountId?:string,attemptedProvider?:DraftRole['provider']}} Row
 */

// A closed modal stops dispatch, but the current worker request can still finish.
// Keep its result in this tab until the operator has seen and dismissed the batch.
/** @type {Map<string, ReturnType<typeof batch>>} */
const attempts = new Map()

/** @param {Project} project @param {Preset} preset @param {string} key @param {Snapshot} [snapshot] */
function batch(project, preset, key, snapshot) {
  /** @type {Set<() => void>} */
  const listeners = new Set()
  const pooled = !project.demo && hasAccountPool(snapshot)
  // Keep the proposed connection with this attempt across retries and
  // reopenings. The original preset still identifies the library revision.
  let rules = preset.rules
  /** @type {Row[]} */
  let rows = resolveNames(preset.members, project.workers).map((member, slot) => ({
    slot,
    member: {
      ...member,
      ...(pooled && { accountId: 'default' }),
      ...(project.noRepository || noCheckout(member)
        ? { modules: withoutCheckout(member.modules), isolated: false }
        : {}),
    },
    result: { status: 'pending' },
  }))
  return {
    preset,
    ruleAttempts: /** @type {Map<string,string>} */ (new Map()),
    read: () => rows,
    readRules: () => rules,
    /** @param {import('./presets.mjs').TemplateRule | undefined} rule */
    chooseRule(rule) {
      rules = rule ? [rule] : []
      for (const listener of listeners) listener()
    },
    /** @param {() => void} listener */
    subscribe(listener) {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
    /** @param {Row[]} next */
    update(next) {
      rows = next
      if (rows.some((r) => r.result.status !== 'pending')) attempts.set(key, this)
      for (const listener of listeners) listener()
    },
    dismiss() {
      if (attempts.get(key) === this) attempts.delete(key)
    },
  }
}

/** @param {Project} project @param {Preset} source @param {Snapshot} [snapshot] */
export function previewBatch(project, source, snapshot) {
  const preset = portablePreset(source)
  const key = JSON.stringify([project.id, project.cwd, !!project.demo, preset.id])
  const previous = attempts.get(key)
  if (
    previous &&
    (previous.read().some((r) => r.result.status === 'creating') ||
      JSON.stringify(previous.preset) === JSON.stringify(preset))
  )
    return previous
  return batch(project, preset, key, snapshot)
}

// A lost response cannot prove authorship. Show the matching roster entry
// separately from confirmed requests and never send the same name again.
/** @param {Row[]} rows @param {Project['workers']} workers @returns {Row[]} */
export function reconcileRows(rows, workers) {
  const failed = rows.find((row) => row.result.status === 'failed')
  if (!failed) return rows
  const matches = workers.filter(
    (w) => !w.archived && w.name.toLowerCase() === failed.attemptedName?.toLowerCase(),
  )
  // A later edit may select a new account before the original request is
  // visible. Match the account used for that request, including legacy Default.
  const attempted = Object.hasOwn(failed, 'attemptedAccountId')
    ? failed.attemptedAccountId
    : failed.member.accountId
  const provider = Object.hasOwn(failed, 'attemptedProvider')
    ? failed.attemptedProvider
    : failed.member.provider
  const [match] = matches
  if (
    matches.length !== 1 ||
    (match.provider ?? 'codex') !== (provider ?? 'codex') ||
    (match.accountId ?? 'default') !== (attempted ?? 'default')
  )
    return rows
  return rows.map((row) => (row === failed ? { ...row, result: { status: 'found', id: match.id } } : row))
}
