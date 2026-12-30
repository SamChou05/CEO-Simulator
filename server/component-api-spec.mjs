import { privateText } from './files/private.mjs'
import { safePath } from './files/path.mjs'

/**
 * @typedef {{id:string, description:string, inputs:{name:string,type:'string'|'boolean'|'number'}[],
 * resources:('fileIndex'|'gitHistory'|'store'|'routineEntries'|'records'|'createRecord')[], files:string[], source:string,
 * tests:{input:string,expect:string}[]}} ApiDefinition
 */
export const apiResources = Object.freeze([
  'fileIndex',
  'gitHistory',
  'store',
  'routineEntries',
  'records',
  'createRecord',
])
export const apiSourceLimit = 12000
export const createRecordFields = Object.freeze(
  /** @type {const} */ (['title', 'body', 'label', 'date', 'stage']),
)
export const deskRecordStages = Object.freeze({
  content: Object.freeze(['draft', 'review', 'scheduled', 'published']),
  operations: Object.freeze(['todo', 'doing', 'blocked', 'done']),
})
const record = (value) =>
  value !== null && typeof value === 'object' && Object.getPrototypeOf(value) === Object.prototype
function fields(value, ...keys) {
  return (
    record(value) && Object.keys(value).length === keys.length && keys.every((k) => Object.hasOwn(value, k))
  )
}
const plain = (s, max) =>
  typeof s === 'string' &&
  s.length <= max &&
  s.isWellFormed() &&
  !/[\p{Cc}\p{Cf}]/u.test(s) &&
  !privateText(s)
export const validApiId = (id) =>
  typeof id === 'string' && id.length <= 48 && /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(id)
const argumentName = (name) =>
  typeof name === 'string' &&
  /^[a-zA-Z][a-zA-Z0-9_]{0,47}$/.test(name) &&
  !Object.hasOwn(Object.prototype, name) &&
  name !== 'prototype'
export function validArguments(args) {
  return (
    record(args) &&
    Object.keys(args).length <= 12 &&
    JSON.stringify(args).length <= 4096 &&
    Object.entries(args).every(
      ([name, value]) =>
        argumentName(name) &&
        (typeof value === 'boolean' ||
          Number.isFinite(value) ||
          (typeof value === 'string' &&
            value.length <= 2048 &&
            value.isWellFormed() &&
            !/[\p{Cc}\p{Cf}]/u.test(value.replace(/[\n\r\t]/g, '')) &&
            !privateText(value))),
    )
  )
}
/** @param {ApiDefinition} api @param {string} [space] */
export function validApiInput(api, input, space) {
  return (
    (api.resources.includes('createRecord') ? validCreateRecordInput(input, space) : validArguments(input)) &&
    Object.keys(input).length === api.inputs.length &&
    api.inputs.every((field) => Object.hasOwn(input, field.name) && typeof input[field.name] === field.type)
  )
}

export function validRecordDate(date) {
  if (date === '') return true
  if (typeof date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(date) || date.startsWith('0000')) return false
  const day = Date.parse(date + 'T00:00:00Z')
  return Number.isFinite(day) && new Date(day).toISOString().slice(0, 10) === date
}

// Definition tests have no workspace. Live calls must pass the actual host scope.
export function validCreateRecordInput(input, space) {
  if (!fields(input, ...createRecordFields) || !validArguments(input)) return false
  if (createRecordFields.some((name) => typeof input[name] !== 'string')) return false
  const { title, label, date, stage } = input
  if (space !== undefined && (typeof space !== 'string' || !Object.hasOwn(deskRecordStages, space)))
    return false
  const stages = space === undefined ? Object.values(deskRecordStages) : [deskRecordStages[space]]
  return (
    title.length <= 160 &&
    !!title.trim() &&
    label.length <= 80 &&
    !/[\r\n\t\u2028\u2029]/u.test(title + label) &&
    validRecordDate(date) &&
    (stage !== 'scheduled' || date !== '') &&
    stages.some((choices) => choices.includes(stage))
  )
}

/** Match a validated handler's resource request to the host that will execute it.
 * @param {ApiDefinition} api
 * @param {string} [space] Omitted only for Coding.
 */
export function apiAllowedIn(api, space) {
  if (space === undefined)
    return (
      !api.resources.includes('routineEntries') &&
      !api.resources.includes('records') &&
      !api.resources.includes('createRecord')
    )
  if (typeof space !== 'string' || !space || api.files.length) return false
  return api.resources.every(
    (r) =>
      r === 'store' ||
      (r === 'routineEntries' && space.startsWith('custom-')) ||
      ((r === 'records' || r === 'createRecord') && Object.hasOwn(deskRecordStages, space)),
  )
}

/** @returns {value is ApiDefinition} */
export function validApi(value) {
  try {
    if (!fields(value, 'id', 'description', 'inputs', 'resources', 'files', 'source', 'tests')) return false
    const { id, description, inputs, resources, files, source, tests } = value
    if (
      !validApiId(id) ||
      !plain(description, 200) ||
      !description.trim() ||
      !Array.isArray(inputs) ||
      inputs.length > 12 ||
      inputs.some(
        (i) =>
          !fields(i, 'name', 'type') ||
          !argumentName(i.name) ||
          !['string', 'number', 'boolean'].includes(i.type),
      ) ||
      new Set(inputs.map((i) => i.name)).size !== inputs.length ||
      !Array.isArray(resources) ||
      resources.some((r) => !apiResources.includes(r)) ||
      new Set(resources).size !== resources.length ||
      !Array.isArray(files) ||
      files.length > 4 ||
      files.some((f) => !safePath(f) || !plain(f, 512) || f !== f.trim()) ||
      new Set(files).size !== files.length ||
      (resources.some(
        (r) => r === 'store' || r === 'routineEntries' || r === 'records' || r === 'createRecord',
      ) &&
        (resources.length !== 1 || files.length)) ||
      (resources.includes('createRecord') &&
        (inputs.length !== createRecordFields.length ||
          createRecordFields.some(
            (name) => !inputs.some((input) => input.name === name && input.type === 'string'),
          ))) ||
      typeof source !== 'string' ||
      !source.trim() ||
      source.length > apiSourceLimit ||
      /[\p{Cc}\p{Bidi_Control}]/u.test(source.replace(/[\t\r\n]/g, ''))
    )
      return false
    return (
      Array.isArray(tests) &&
      tests.length >= 1 &&
      tests.length <= 4 &&
      tests.every(
        (t) =>
          fields(t, 'input', 'expect') &&
          typeof t.input === 'string' &&
          t.input.length <= 4096 &&
          validApiInput(value, JSON.parse(t.input)) &&
          typeof t.expect === 'string' &&
          t.expect.length <= 4096 &&
          record(JSON.parse(t.expect)),
      )
    )
  } catch {
    return false
  }
}
