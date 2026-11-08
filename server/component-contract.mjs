import { validApiId, validArguments } from './component-api-spec.mjs'
import { privateText } from './files/private.mjs'

/**
 * This is the entire request vocabulary of sandboxed JavaScript. The host
 * supplies the project, request key and reviewed recipient separately.
 * @typedef {{kind:'readFile',path:string}
 * | {kind:'api',id:string,input:Record<string,string|number|boolean>}
 * | {kind:'gitDiff',path?:string}
 * | {kind:'githubIssues'}
 * | {kind:'createTask',worker:string,title:string}
 * | {kind:'launchAgent',name:string,role:string}} Operation
 */

export const operationKinds = Object.freeze([
  'readFile',
  'gitDiff',
  'githubIssues',
  'createTask',
  'launchAgent',
  'api',
])

function text(value, max, multiline = false) {
  return (
    typeof value === 'string' &&
    !!value &&
    value.length <= max &&
    value === value.trim() &&
    !/[\p{Cc}\p{Cf}\p{Cs}\u2028\u2029]/u.test(multiline ? value.replace(/[\t\n\r]/g, '') : value) &&
    !privateText(value)
  )
}
function file(path) {
  return (
    text(path, 512) &&
    !/^[A-Za-z]:|\\/.test(path) &&
    path.split('/').every((part) => part && part !== '.' && part !== '..')
  )
}

/** @returns {value is Operation} */
export function validOperation(value) {
  if (
    !value ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    Object.getPrototypeOf(value) !== Object.prototype ||
    !Object.hasOwn(value, 'kind')
  )
    return false
  const keys = Object.keys(value)
  const only = (...fields) =>
    keys.length === fields.length + 1 && fields.every((field) => Object.hasOwn(value, field))
  switch (value.kind) {
    case 'api':
      return only('id', 'input') && validApiId(value.id) && validArguments(value.input)
    case 'readFile':
      return only('path') && file(value.path)
    case 'gitDiff':
      return only() || (only('path') && (value.path === '' || file(value.path)))
    case 'githubIssues':
      return only()
    case 'createTask':
      return only('worker', 'title') && text(value.worker, 240) && text(value.title, 4000, true)
    case 'launchAgent':
      return only('name', 'role') && text(value.name, 80) && text(value.role, 240)
    default:
      return false
  }
}
