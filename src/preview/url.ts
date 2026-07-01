// Check the spelling before URL canonicalizes numeric hosts, escapes or empty userinfo.
const loopback = /^https?:\/\/(localhost|127(?:\.\d{1,3}){3}|\[::1\])(?::[1-9]\d{0,4})?(?=[/?#]|$)/i
const invalid = { error: 'Enter an HTTP or HTTPS URL on localhost, 127.x.x.x or [::1].' }

function parseHttpUrl(text: string) {
  try {
    const url = new URL(text)
    if (url.protocol === 'http:' || url.protocol === 'https:') return url
  } catch {
    return undefined
  }
}

function port(url: URL) {
  return url.port || (url.protocol === 'https:' ? '443' : '80')
}

export function validatePreviewUrl(input: string, relayHref: string): { url: string } | { error: string } {
  if (typeof input !== 'string' || /[\p{Cc}\p{Cf}\\]|%(?![\da-f]{2})/iu.test(input)) return invalid
  const text = input.trim()
  const match = loopback.exec(text)
  if (!match || /\s/u.test(text)) return invalid

  const target = parseHttpUrl(text)
  if (target?.hostname !== match[1].toLowerCase()) return invalid

  // Relay can be reached through several loopback aliases. Reserve its entire
  // effective port, including when the browser omits a default port.
  const relay = parseHttpUrl(relayHref)
  if (!relay) return { error: 'Cannot determine the Relay address.' }
  if (port(target) === port(relay)) return { error: 'Choose a different port. This one belongs to Relay.' }
  return { url: target.href }
}
