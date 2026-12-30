import { createHash } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import {
  apiAllowedIn,
  createRecordFields,
  validApi,
  validApiId,
  validApiInput,
} from './component-api-spec.mjs'
import { routineStore } from './routine-store.mjs'
import { hasSpace } from './desk-spaces.mjs'
import { createDeskRecord, lookupDeskRecordCreate, readDeskRecordSummaries } from './desk-store.mjs'
import { validOperation } from './component-contract.mjs'
import { privateText } from './files/private.mjs'
import { safePath } from './files/path.mjs'
import { git, inspect, verifyCheckout } from './git.mjs'
import { runHandler } from './component-api-runtime.mjs'
import { readApiStore, commitApiStore, lookupApiCall } from './component-api-store.mjs'

const object = (o) => o !== null && typeof o === 'object' && Object.getPrototypeOf(o) === Object.prototype
const exact = (o, ...keys) =>
  object(o) && Object.keys(o).length === keys.length && keys.every((k) => Object.hasOwn(o, k))
const invalid = () => new Error('Invalid component API request.')
const writable = (api) => api.resources.includes('store')
const bounded = (o, bytes) => object(o) && Buffer.byteLength(JSON.stringify(o)) <= bytes
const samplePaths = ['README.md', 'src/app.ts', 'src/util.ts', 'test/app.test.ts']
const sampleHistory = [
  { hash: 'abcdef1', date: '2026-01-02', subject: 'Fix search' },
  { hash: 'abcdef2', date: '2026-01-01', subject: 'Add search' },
]
function sample(api, store = {}) {
  if (api.resources.includes('createRecord')) return {}
  return {
    store,
    ...((api.resources.includes('records') || api.resources.includes('routineEntries')) && { records: [] }),
    files: Object.fromEntries(api.files.map((f) => [f, 'Example\n'])),
    paths: api.resources.includes('fileIndex') ? samplePaths : [],
    history: api.resources.includes('gitHistory') ? sampleHistory : [],
    truncated: false,
  }
}
async function execute(api, input, payload, signal) {
  signal?.throwIfAborted()
  const result = await runHandler(api.source, { ...payload, input }, signal)
  signal?.throwIfAborted()
  if (!exact(result, 'data') && !(writable(api) && exact(result, 'data', 'store')))
    throw new Error('handle must return {data} or, with store permission, {data,store}.')
  if (!bounded(result.data, 8192) || privateText(JSON.stringify(result.data)))
    throw new Error('Return a non-private JSON data object up to 8 KiB.')
  if (
    Object.hasOwn(result, 'store') &&
    (!bounded(result.store, 32768) || privateText(JSON.stringify(result.store)))
  )
    throw new Error('Return a non-private JSON store object up to 32 KiB.')
  return result
}

// Deliberately independent of the coordinator, filesystem and SQLite. Even a
// dishonest test can never exercise an approved project operation here.
export async function testComponentApi(body, signal) {
  const api = body?.api
  if (!validApi(api)) throw invalid()
  if (exact(body, 'api', 'input', 'store')) {
    if (
      !validApiInput(api, body.input) ||
      !bounded(body.store, 32768) ||
      (!writable(api) && Object.keys(body.store).length)
    )
      throw invalid()
    return execute(api, body.input, sample(api, body.store), signal)
  }
  if (!exact(body, 'api')) throw invalid()
  let store = {},
    first
  for (const [i, test] of api.tests.entries()) {
    const result = await execute(api, JSON.parse(test.input), sample(api, store), signal)
    if (!isDeepStrictEqual(result.data, JSON.parse(test.expect)))
      throw new Error(
        'Handler test ' + (i + 1) + ' returned different data. Check handle and the expected JSON object.',
      )
    first ??= result.data
    store = result.store ?? store
  }
  return { data: first }
}

async function history(cwd) {
  await verifyCheckout(cwd)
  const raw = await git(
    cwd,
    [
      'log',
      '--no-show-signature',
      '--no-color',
      '--no-notes',
      '-n',
      '51',
      '--format=%H%x00%cs%x00%s',
      'HEAD',
      '--',
    ],
    512 * 1024,
  ).catch(async (error) => {
    if ((await inspect(cwd)).unborn) return ''
    throw error
  })
  if (!raw) return { history: [], truncated: false }
  const rows = raw.trimEnd().split('\n')
  const commits = []
  let truncated = rows.length > 50
  for (const row of rows.slice(0, 50)) {
    const [hash, date, subject, ...other] = row.split('\0')
    if (
      other.length ||
      !/^([0-9a-f]{40}|[0-9a-f]{64})$/.test(hash) ||
      !/^\d{4}-\d{2}-\d{2}$/.test(date) ||
      !subject ||
      /[\p{Cc}\p{Cf}]/u.test(subject) ||
      privateText(subject)
    ) {
      truncated = true
      continue
    }
    truncated ||= subject.length > 400
    commits.push({ hash: hash.slice(0, 7), date, subject: subject.slice(0, 400) })
  }
  return { history: commits, truncated }
}

function emptyInputs() {
  return { paths: [], history: [], files: Object.create(null), store: {}, truncated: false }
}

async function projectInputs(api, p, current, action) {
  const payload = emptyInputs()
  let checkoutId
  if (api.resources.includes('gitHistory')) {
    if (p.demo) throw new Error()
    Object.assign(payload, await history(p.cwd))
    current()
  }
  if (api.resources.includes('fileIndex')) {
    const listing = await action({ type: 'listFiles' })
    checkoutId = listing.checkoutId
    payload.truncated ||= listing.truncated
    let size = 0
    for (const { path } of listing.files) {
      if (!safePath(path)) {
        payload.truncated = true
        continue
      }
      size += JSON.stringify(path).length + 1
      if (size > 120000) {
        payload.truncated = true
        break
      }
      payload.paths.push(path)
    }
  }
  for (const path of api.files) {
    const file = await action({ type: 'readFile', path, ...(checkoutId && { checkoutId }) })
    if (file.binary || file.truncated || file.text.length > 12000 || privateText(file.text)) throw new Error()
    payload.files[path] = file.text
  }
  return payload
}

function projectTarget(workspace, project, key, signal) {
  const matches = workspace.projects.filter((p) => p.id === project)
  if (matches.length !== 1) throw invalid()
  const [p] = matches
  const cwd = p.cwd,
    branch = p.branch
  const current = () => {
    signal?.throwIfAborted()
    if (
      !workspace.projects.includes(p) ||
      p.id !== project ||
      p.cwd !== cwd ||
      p.branch !== branch ||
      workspace.runtimeWrites.hold(p)
    )
      throw new Error('The project changed or is unavailable. Review the request again.')
  }
  const action = async (fields) => {
    current()
    const result = await workspace.action({ ...fields, project, key })
    current()
    return result
  }
  return {
    current,
    async inputs(api) {
      return projectInputs(api, p, current, action).catch(() => {
        throw new Error(
          'Could not read the approved project data. Check the checkout, file size and private paths.',
        )
      })
    },
  }
}

function deskTarget({ db }, space, signal) {
  return {
    current() {
      signal?.throwIfAborted()
      if (!hasSpace(db, space)) throw new Error('This workspace is unavailable.')
    },
    inputs(api) {
      const payload = emptyInputs()
      if (api.resources.includes('records')) Object.assign(payload, readDeskRecordSummaries(db, space))
      if (api.resources.includes('routineEntries')) {
        const { entries } = routineStore(db, { action: 'inspect', space })
        const records = entries
          .slice(0, 100)
          .filter(({ title }) => !privateText(title))
          .map(({ title, createdAt, revision }) => ({ title, createdAt, revision }))
        Object.assign(payload, { records, truncated: entries.length > records.length })
      }
      return payload
    },
  }
}

// The host posts the exact reviewed definition and typed call. No executable
// handler is registered in the router or granted ambient server authority.
export async function componentApi(workspace, body, signal) {
  const desk = exact(body, 'space', 'component', 'api', 'operation', 'key')
  if (!desk && !exact(body, 'project', 'component', 'api', 'operation', 'key')) throw invalid()
  const { project, space, component, api, operation: op, key } = body
  if (
    (desk ? typeof space !== 'string' || !space : typeof project !== 'string' || !project) ||
    !validApiId(component) ||
    !validApi(api) ||
    !apiAllowedIn(api, space) ||
    !validOperation(op) ||
    op.kind !== 'api' ||
    op.id !== api.id ||
    !validApiInput(api, op.input, space) ||
    typeof key !== 'string' ||
    !/^[-\w]{1,128}$/.test(key)
  )
    throw invalid()
  const { current, inputs } = desk
    ? deskTarget(workspace.store, space, signal)
    : projectTarget(workspace, project, key, signal)
  current()
  if (api.resources.includes('createRecord')) {
    const { db } = workspace.store
    // The output of handle has no authority over the record. Use the same
    // reviewed snapshot for the handler, receipt and eventual write.
    const input = Object.fromEntries(createRecordFields.map((name) => [name, op.input[name]]))
    const receipt = {
      key,
      digest: createHash('sha256')
        .update(JSON.stringify([space, component, api, input]))
        .digest('hex'),
    }
    const prior = lookupDeskRecordCreate(db, receipt)
    if (prior !== undefined) return prior
    const { data } = await execute(api, input, {}, signal)
    current()
    return createDeskRecord(db, space, input, receipt, data)
  }
  const args = [workspace.store, desk ? { space } : project, component, api.id]
  const receipt = {
    key,
    digest: createHash('sha256')
      .update(JSON.stringify([api, op]))
      .digest('hex'),
  }
  let saved
  if (writable(api)) {
    const prior = lookupApiCall(...args, receipt)
    if (prior !== undefined) return prior
    saved = readApiStore(...args)
  }
  const payload = await inputs(api)
  current()
  if (saved) payload.store = saved.store
  const result = await execute(api, op.input, payload, signal)
  current()
  if (saved) {
    return commitApiStore(...args, {
      ...receipt,
      revision: saved.revision,
      store: result.store ?? saved.store,
      result: result.data,
    })
  }
  return result.data
}
