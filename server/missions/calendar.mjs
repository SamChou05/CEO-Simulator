// Pure civil-time arithmetic for host decisions and browser previews. Every
// instant is epoch milliseconds. Never consult the machine's local time zone.
const hour = 3_600_000
const day = 24 * hour
const end = Date.UTC(9999, 0, 1)
const isoDay = (midnight) => new Date(midnight).toISOString().slice(0, 10)

function parseDay(text) {
  if (typeof text !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(text))
    throw new RangeError('Expected YYYY-MM-DD')
  const value = Date.parse(text + 'T00:00:00Z')
  if (!Number.isFinite(value) || value < 0 || value >= end || isoDay(value) !== text)
    throw new RangeError('Choose a valid date from 1970 through 9998.')
  return value
}

// Encode wall coordinates as UTC milliseconds solely for arithmetic.
function wallReader(timeZone) {
  if (
    typeof timeZone !== 'string' ||
    timeZone.length > 80 ||
    !/^(?:UTC|[A-Za-z]+(?:\/[A-Za-z0-9_+-]+)+)$/.test(timeZone)
  )
    throw new RangeError('Choose UTC or a named time zone.')
  let fmt
  try {
    fmt = new Intl.DateTimeFormat('en-US', {
      calendar: 'iso8601',
      numberingSystem: 'latn',
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hourCycle: 'h23',
    })
  } catch {
    throw new RangeError('Choose a supported time zone.')
  }
  return (instant) => {
    const parts = {}
    for (const { type, value } of fmt.formatToParts(instant)) parts[type] = value
    return Date.UTC(+parts.year, +parts.month - 1, +parts.day, +parts.hour, +parts.minute, +parts.second)
  }
}

// Sample each side of nearby transitions. Round-trip each candidate to
// distinguish a gap from both sides of a fold. This assumes modern IANA
// offsets persist for at least 12 hours, including half-hour DST changes.
function resolveWall(wall, read) {
  const offsets = new Set()
  for (let probe = wall - 36 * hour; probe <= wall + 36 * hour; probe += 12 * hour)
    offsets.add(read(probe) - probe)
  const matches = []
  for (const offset of offsets) {
    const instant = wall - offset
    if (read(instant) === wall) matches.push(instant)
  }
  if (matches.length === 0) return null
  return { instant: Math.min(...matches), repeated: matches.length > 1 }
}

// The first date anchors the weekday. The caller owns a monotonic cursor
// representing the last settled civil date, never the current wall clock.
export function resolveCalendar(rule, nowMs, cursorDate) {
  if (
    !rule ||
    typeof rule !== 'object' ||
    Array.isArray(rule) ||
    Reflect.ownKeys(rule).length !== 4 ||
    !['frequency', 'start', 'time', 'timeZone'].every((key) => Object.hasOwn(rule, key))
  )
    throw new RangeError('Expected exactly frequency, start, time and timeZone.')
  const { frequency, start, time, timeZone } = rule
  if (!['once', 'daily', 'weekly'].includes(frequency)) throw new RangeError('Unsupported frequency')
  if (!Number.isSafeInteger(nowMs) || nowMs < 0 || nowMs >= end) throw new RangeError('Invalid clock')
  if (typeof time !== 'string' || !/^([01]\d|2[0-3]):[0-5]\d$/.test(time))
    throw new RangeError('Expected HH:mm')
  const first = parseDay(start)
  const at = +time.slice(0, 2) * hour + +time.slice(3) * 60_000
  const period = frequency === 'once' ? 0 : frequency === 'daily' ? day : 7 * day
  const cursor = cursorDate == null ? -Infinity : parseDay(cursorDate)
  if (cursorDate != null && (cursor < first || (period ? (cursor - first) % period !== 0 : cursor !== first)))
    throw new RangeError('Cursor does not match this calendar')

  const read = wallReader(timeZone)
  const cache = new Map()
  function slot(midnight) {
    if (midnight >= end) throw new RangeError('Date beyond supported calendar.')
    if (!cache.has(midnight)) {
      const value = resolveWall(midnight + at, read)
      cache.set(midnight, value && { date: isoDay(midnight), ...value })
    }
    return cache.get(midnight)
  }

  const reason = 'This local time does not exist in ' + timeZone
  if (!period) {
    const occurrence = slot(first)
    if (!occurrence) throw new RangeError(reason + '. Select a different time.')
    return {
      due: first > cursor && occurrence.instant <= nowMs ? occurrence : null,
      next: first > cursor && occurrence.instant > nowMs ? occurrence : null,
      skipped: [],
    }
  }

  // Jump straight to the newest possible due date. Offsets are shorter
  // than one day. Using an instant bound also handles a fold across midnight,
  // when today's date is briefly earlier than an already-due occurrence.
  const earliest = Math.max(first, cursor + period)
  const upper = Math.min(nowMs + day - at, end - 1)
  let date = first + Math.floor((upper - first) / period) * period
  let due = null
  // At most two days of offset uncertainty plus a missing date (e.g. Apia).
  for (let n = 0; date >= earliest; n++, date -= period) {
    if (n >= 5) throw new RangeError('Unable to resolve nearby dates. Review the calendar.')
    const candidate = slot(date)
    if (candidate && candidate.instant <= nowMs) {
      due = candidate
      break
    }
  }
  const skipped = []
  date = Math.max(earliest, date + period)
  for (let n = 0; n < 5; n++, date += period) {
    const next = slot(date)
    if (next) return { due, next, skipped }
    skipped.push({ date: isoDay(date), reason })
  }
  throw new RangeError('Unable to resolve nearby dates. Review the calendar.')
}
