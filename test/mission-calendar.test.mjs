import test from 'node:test'
import assert from 'node:assert/strict'
import { resolveCalendar } from '../server/missions/calendar.mjs'

const base = { frequency: 'daily', start: '2026-01-01', time: '09:00', timeZone: 'America/Los_Angeles' }
const run = (overrides, iso, cursor) => resolveCalendar({ ...base, ...overrides }, Date.parse(iso), cursor)
const at = (date, iso, repeated = false) => ({ date, instant: Date.parse(iso), repeated })

test('once is due at the exact minute, remains inspectable offline, stops at receipt', () => {
  const once = { frequency: 'once' }
  const expected = at('2026-01-01', '2026-01-01T17:00:00Z')
  assert.deepEqual(run(once, '2026-01-01T16:59:59.999Z'), { due: null, next: expected, skipped: [] })
  assert.deepEqual(run(once, '2026-01-01T17:00:00Z'), { due: expected, next: null, skipped: [] })
  assert.deepEqual(run(once, '2026-12-22T23:00Z').due, expected)
  assert.deepEqual(run(once, '2026-12-22T23:00Z', expected.date), { due: null, next: null, skipped: [] })
})

test('Los Angeles spring gap is rejected once and skipped for a recurrence', () => {
  const rule = { time: '02:30', start: '2026-03-08' }
  const now = '2026-03-08T13:00Z'
  assert.throws(() => run({ ...rule, frequency: 'once' }, now), /does not exist/)
  const result = run(rule, now)
  assert.equal(result.due, null)
  assert.deepEqual(result.skipped, [
    { date: '2026-03-08', reason: 'This local time does not exist in America/Los_Angeles' },
  ])
  assert.deepEqual(result.next, at('2026-03-09', '2026-03-09T09:30Z'))
  assert.deepEqual(run({ ...rule, start: '2026-03-07' }, now).due, at('2026-03-07', '2026-03-07T10:30Z'))
})

test('Los Angeles fold resolves to its earlier instant even during the second 01:10', () => {
  const rule = { time: '01:30', start: '2026-11-01' }
  const first = at('2026-11-01', '2026-11-01T08:30Z', true)
  const next = at('2026-11-02', '2026-11-02T09:30Z')
  for (const frequency of ['once', 'daily']) {
    const spec = { ...rule, frequency }
    assert.deepEqual(run(spec, '2026-11-01T08:29Z').next, first)
    for (const instant of ['2026-11-01T08:30Z', '2026-11-01T09:10Z', '2026-11-01T09:30Z']) {
      assert.deepEqual(run(spec, instant).due, first)
      assert.equal(run(spec, instant, first.date).due, null)
    }
  }
  assert.deepEqual(run(rule, '2026-11-01T09:10Z', first.date).next, next)
})

test('Lord Howe half-hour change skips 02:15 in spring, resolves 01:45 once in fall', () => {
  const timeZone = 'Australia/Lord_Howe'
  const gap = run({ timeZone, time: '02:15', start: '2026-10-04' }, '2026-10-04T00:00Z')
  assert.equal(gap.due, null)
  assert.equal(gap.skipped[0].date, '2026-10-04')
  assert.deepEqual(gap.next, at('2026-10-05', '2026-10-04T15:15Z'))
  const fold = run({ timeZone, time: '01:45', start: '2026-04-05' }, '2026-04-04T15:05Z')
  assert.deepEqual(fold.due, at('2026-04-05', '2026-04-04T14:45Z', true))
})

test('a wholly missing date in Apia does not roll forward to a duplicate day', () => {
  const spec = { start: '2011-12-30', time: '10:00', timeZone: 'Pacific/Apia' }
  const value = run(spec, '2011-12-30T19:59Z')
  assert.equal(value.due, null)
  assert.equal(value.skipped[0].date, '2011-12-30')
  assert.deepEqual(value.next, at('2011-12-31', '2011-12-30T20:00Z'))
  assert.deepEqual(run(spec, '2011-12-30T20:00Z').due, value.next)
})

test('weekly weekday and wall time survive DST instead of adding seven 24-hour days', () => {
  const spec = { frequency: 'weekly', start: '2026-03-01' }
  const value = run(spec, '2026-03-07T23:59Z')
  assert.deepEqual(value.due, at('2026-03-01', '2026-03-01T17:00Z'))
  assert.deepEqual(value.next, at('2026-03-08', '2026-03-08T16:00Z'))
  const gap = run({ ...spec, time: '02:30' }, '2026-03-08T12:00Z', '2026-03-01')
  assert.equal(gap.due, null)
  assert.deepEqual(gap.next, at('2026-03-15', '2026-03-15T09:30Z'))
})

test('years offline coalesce to newest due, day before local deadline, no backlog replay', () => {
  const rule = { start: '1990-01-01', time: '00:00', timeZone: 'Asia/Kathmandu' }
  const now = '2026-12-10T18:14:59.999Z'
  const value = run(rule, now)
  assert.deepEqual(value.due, at('2026-12-10', '2026-12-09T18:15Z'))
  assert.deepEqual(value.next, at('2026-12-11', '2026-12-10T18:15Z'))
  assert.equal(run(rule, now, value.due.date).due, null)
  const weekly = run({ frequency: 'weekly', start: '1990-01-01' }, '2026-12-12T18:00Z')
  assert.deepEqual(weekly.due, at('2026-12-07', '2026-12-07T17:00Z'))
})

test('reading twice and reversing the clock cannot re-open an acknowledged day', () => {
  const current = run({}, '2026-12-11T19:00Z')
  assert.deepEqual(run({}, '2026-12-11T19:00Z'), current)
  for (const instant of ['2026-11-05T01:00Z', '2026-12-11T22:00Z', '2026-12-12T16:59Z']) {
    const state = run({}, instant, current.due.date)
    assert.equal(state.due, null)
    assert.deepEqual(state.next, current.next)
  }
  assert.deepEqual(run({}, '2026-12-12T17:00Z', current.due.date).due, current.next)
})

test('bad clocks, zones, dates, intervals and mismatched cursors fail closed', () => {
  const instant = '2026-11-09T12:00Z'
  for (const bad of [
    { frequency: 'hourly' },
    { timeZone: 'Not/Here' },
    { timeZone: undefined },
    { timeZone: '+05:00' },
    { time: '24:00' },
    { time: '2:00' },
    { start: '2026-02-29' },
    { start: '1/2/26' },
  ])
    assert.throws(() => run(bad, instant), RangeError)
  assert.throws(() => run({}, 'bogus'), RangeError)
  assert.throws(() => run({ frequency: 'weekly' }, instant, '2026-01-02'), RangeError)
  assert.throws(() => run({}, instant, '2025-12-31'), RangeError)
})

test('a rollback across midnight keeps a due next-day review visible even on the previous local day', () => {
  const rule = { timeZone: 'Antarctica/Casey', start: '2010-03-05', time: '00:30' }
  // At 15:00 UTC March 5 02:00 became March 4 23:00.
  const expected = at('2010-03-05', '2010-03-04T13:30Z', true)
  const state = run(rule, '2010-03-04T15:15Z')
  assert.deepEqual(state.due, expected)
  assert.deepEqual(state.next, at('2010-03-06', '2010-03-05T16:30Z'))
  assert.equal(run(rule, '2010-03-04T16:30Z', expected.date).due, null)
})

test('calendar input rejects extra metadata, abbreviations, offsets and malformed values', () => {
  for (const input of [
    undefined,
    null,
    [],
    { ...base, note: 'do not keep' },
    { ...base, time: undefined },
    { ...base, timeZone: 'PST' },
    { ...base, timeZone: '-0700' },
    { ...base, timeZone: ['UTC'] },
    { ...base, timeZone: 'UTC\0' },
    { ...base, start: '1969-12-31' },
    { ...base, start: '9999-01-01' },
  ])
    assert.throws(() => resolveCalendar(input, 0), RangeError)
  for (const now of [null, undefined, -1, 0.1, Infinity, Date.UTC(9999, 0, 1)])
    assert.throws(() => resolveCalendar(base, now), /clock/)
  const zero = { ...base, start: '1970-01-01', time: '00:00', timeZone: 'UTC' }
  const state = resolveCalendar(zero, 0, null)
  assert.deepEqual(state.due, { date: zero.start, instant: 0, repeated: false })
  assert.deepEqual(state.next, at('1970-01-02', '1970-01-02T00:00Z'))
})
