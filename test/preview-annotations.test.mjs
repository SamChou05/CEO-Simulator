import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { stripTypeScriptTypes } from 'node:module'
import test from 'node:test'

const source = await readFile(new URL('../src/preview/annotations.ts', import.meta.url), 'utf8')
const { feedbackContext, pointInViewport, rectangle } = await import(
  'data:text/javascript,' + encodeURIComponent(stripTypeScriptTypes(source))
)

const desktop = { name: 'Desktop', width: 1280, height: 800 }
const bounds = { x: 24.5, y: 103.25, width: 640, height: 400 }

test('preview projects pointer positions to the true viewport at a reduced scale', () => {
  assert.deepEqual(pointInViewport({ x: 184.5, y: 203.25 }, bounds, desktop), { x: 320, y: 200 })
  assert.deepEqual(pointInViewport({ x: 100.8, y: 123.4 }, bounds, desktop), { x: 153, y: 40 })
})

test('preview clamps captured drags outside the overlay and handles zero-size bounds', () => {
  assert.deepEqual(pointInViewport({ x: -10, y: 550 }, bounds, desktop), { x: 0, y: 800 })
  assert.deepEqual(pointInViewport({ x: 800, y: 0 }, bounds, desktop), { x: 1280, y: 0 })
  const hidden = { x: 0, y: 0, width: 0, height: 0 }
  assert.deepEqual(pointInViewport({ x: 0, y: 0 }, hidden, desktop), { x: 0, y: 0 })
})

test('preview rectangles use rounded endpoints regardless of drag direction', () => {
  const a = { x: 2.6, y: 19.7 }
  const b = { x: 8.1, y: 4.2 }
  const expected = { x: 3, y: 4, width: 5, height: 16 }
  assert.deepEqual(rectangle(a, b), expected)
  assert.deepEqual(rectangle(b, a), expected)
  assert.deepEqual(rectangle(a, a), { x: 3, y: 20, width: 0, height: 0 })
})

test('preview feedback groups exact start URLs and viewport sizes and retains annotation IDs and notes', () => {
  const first = {
    id: 2,
    url: 'http://localhost:5173/account?mode=edit#name',
    viewport: desktop,
    rect: { x: 100, y: 250, width: 90, height: 42 },
    label: '  Save button  ',
    note: 'Click Save.\nThe dialog stays open.',
  }
  const result = feedbackContext([
    first,
    { ...first, id: 4, viewport: { ...desktop, width: 1440 }, label: 'Title' },
    { ...first, id: 6, viewport: { ...desktop }, label: 'Missing name', note: '' },
    { ...first, id: 9, url: 'http://localhost:5173/profile', label: 'Profile' },
  ])
  assert.equal(result.split(first.url).length - 1, 2)
  assert.match(
    result,
    /#2 Save button \(x=100, y=250, width=90, height=42\)\nClick Save\.\nThe dialog stays open\./,
  )
  assert.match(result, /Desktop · 1280 × 800 px.*#2 .*#6 Missing name.*Desktop · 1440 × 800 px.*#4 Title/s)
  assert.match(result, /http:\/\/localhost:5173\/profile\nDesktop · 1280 × 800 px.*#9 Profile/s)
  assert.equal(feedbackContext([]), '')
})
