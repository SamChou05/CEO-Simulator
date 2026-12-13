import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'

const trusted = (name) => ['relayBody', 'relayBrief', 'relayInstructions', 'relayAssignment'].includes(name)

// Independent of the production encoder. Preserve arrival order to catch
// missing, reordered or repeated parts, including an unchanged prefix.
function decode(prefix, chunks, expected, version = 0) {
  const text = chunks
    .map(([, value]) => {
      assert.ok(Buffer.byteLength(value) <= 3600)
      if (!trusted(prefix)) assert.doesNotMatch(value, /[<>]/)
      return value
    })
    .join('')
  const id = prefix + createHash('sha256').update(text).digest('hex').slice(0, 32)
  const source = version ? id + 'v' + version.toString(36) : id
  chunks.forEach(([key], i) => assert.equal(key, source + 'p' + String(i).padStart(3, '0')))
  if (expected !== undefined)
    assert.deepEqual(expected, chunks.length ? { id: source, parts: chunks.length } : null)
  return text
}

export function groupText(entries, prefix = 'relayBody', version) {
  assert.equal(entries.relayActive.kind, 'application')
  const { groups } = JSON.parse(entries.relayActive.value)
  assert.ok(Object.hasOwn(groups, prefix))
  const chunks = Object.entries(entries)
    .filter(([key]) => key.startsWith(prefix))
    .map(([key, entry]) => {
      assert.equal(entry.kind, trusted(prefix) ? 'application' : 'untrusted')
      return [key, entry.value]
    })
  return decode(prefix, chunks, groups[prefix], version)
}

// The caller supplies only blocks of the expected role. Codex wraps each
// application source in <key> and each untrusted source in <external_key>.
export function providerGroup(parts, prefix, expected, version) {
  const wrapper = trusted(prefix) ? '' : 'external_'
  const chunks = parts
    .filter((text) => text.startsWith('<' + wrapper + prefix))
    .map((text) => {
      const key = text.slice(1, text.indexOf('>'))
      assert.ok(text.endsWith('</' + key + '>'), key)
      return [key.slice(wrapper.length), text.slice(key.length + 2, -(key.length + 3))]
    })
  assert.ok(chunks.length, 'Missing ' + prefix)
  return decode(prefix, chunks, expected, version)
}

export function activeMarker(input) {
  const current = input.slice(input.findLastIndex((item) => item.role === 'assistant') + 1)
  const markers = current
    .filter((x) => x.role === 'developer')
    .flatMap((x) => x.content.map((p) => p.text))
    .filter((text) => text.startsWith('<relayActive>'))
  assert.equal(markers.length, 1)
  assert.ok(markers[0].endsWith('</relayActive>'))
  const active = JSON.parse(markers[0].slice('<relayActive>'.length, -'</relayActive>'.length))
  assert.deepEqual(Object.keys(active.groups).sort(), [
    ...(active.groups.relayAssignment ? ['relayAssignment'] : []),
    'relayBody',
    ...(active.groups.relayBrief ? ['relayBrief'] : []),
    'relayDeferred',
    'relayEvidence',
    ...(active.groups.relayInstructions ? ['relayInstructions'] : []),
    'relayResults',
  ])
  return active
}
