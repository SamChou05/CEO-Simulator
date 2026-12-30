import { apiAllowedIn, validApi } from './component-api-spec.mjs'

/** @param {string} [space] */
export function validFrontend(value, space) {
  const line = (s, max) =>
    typeof s === 'string' && s.length <= max && s.isWellFormed() && !/[\p{Cc}\p{Bidi_Control}]/u.test(s)
  return (
    !!value &&
    typeof value === 'object' &&
    Object.keys(value).length === 4 &&
    line(value.name, 80) &&
    !!value.name.trim() &&
    line(value.summary, 420) &&
    typeof value.source === 'string' &&
    !!value.source.trim() &&
    value.source.length <= 60000 &&
    value.source.isWellFormed() &&
    !/[\p{Cc}\p{Bidi_Control}]/u.test(value.source.replace(/[\r\n\t]/g, '')) &&
    Array.isArray(value.apis) &&
    value.apis.length <= 8 &&
    value.apis.every(
      (api) =>
        validApi(api) &&
        apiAllowedIn(api, space) &&
        api.resources.every((r) =>
          ['fileIndex', 'gitHistory', 'store', 'routineEntries', 'records', 'createRecord'].includes(r),
        ),
    ) &&
    new Set(value.apis.map((api) => api.id)).size === value.apis.length &&
    JSON.stringify(value).length <= 120000
  )
}
