import assert from 'node:assert/strict'
import test from 'node:test'
import { gradeFiles } from '../scripts/coding-cases.mjs'
import { trial } from '../scripts/parallel/search.mjs'

const {
  files,
  parts: [search, display],
  check,
} = trial

const left = {
  'pages.mjs':
    files['pages.mjs'] +
    `
export function searchOptions(options = {}) {
  const {limit = 100,compact = false} = options
  if (typeof options !== 'object' || Array.isArray(options) ||
      Object.keys(options).some(k=>!['compact','limit'].includes(k)) ||
      typeof compact !== 'boolean' || !Number.isInteger(limit) || limit<1 || limit>100)
    throw new Error('Invalid options')
  return {limit,compact}
}`,
  'search.mjs': files['search.mjs']
    .replace('pages, stale', 'pages, stale, searchOptions')
    .replace('const hitLimit = 100', '')
    .replace('matches, resume) {', 'matches, resume, hitLimit, compact) {')
    .replace('!next && truncated)', '!next && truncated,compact)')
    .replace(
      'binding, cursor) {',
      'binding, cursor, options) {\n const {limit:hitLimit,compact} = searchOptions(options)',
    )
    .replace('pattern.flags]', 'pattern.flags,hitLimit,compact]')
    .replace('pattern, matches, resume)\n', 'pattern, matches, resume, hitLimit, compact)\n')
    .replace("'100 matching lines reached.'", "hitLimit+' matching lines reached.'"),
}

const right = {
  'excerpt.mjs': files['excerpt.mjs']
    .replace('const snippetLimit = 240', '')
    .replace(
      'length, truncated) {',
      'length, truncated=false, compact=false) {\n const snippetLimit = compact?160:240',
    ),
  'demo.mjs':
    files['demo.mjs'] +
    String.raw`
import { excerpt } from './excerpt.mjs'
export function demoExcerpt(path,line,column,length,compact=false) {
  if (![line,column,length].every(n=>Number.isInteger(n) && n>0)) return
  const row = examples.get(path)?.split(/\r\n?|\n/)[line-1]
  const start = column-1
  if(!row || start+length>row.length || !row.slice(start,start+length).isWellFormed()) return
  return excerpt(row,start,length,false,compact)
}`,
}

test('parallel search edits are independent, with combined navigation and display checks', () => {
  const fixed = { ...files, ...left, ...right }
  for (const [part, patch] of [
    [search, left],
    [display, right],
  ]) {
    assert.deepEqual(part.edit.slice().sort(), Object.keys(patch).sort())
    assert.ok(!gradeFiles(files, part.test).ok)
    assert.ok(gradeFiles({ ...files, ...patch }, part.test).ok)
    assert.ok(gradeFiles(fixed, part.test).ok)
    assert.ok(!gradeFiles({ ...files, ...patch }, check).ok)
  }
  assert.ok(!gradeFiles(files, check).ok)
  assert.ok(gradeFiles(fixed, check).ok)
})
