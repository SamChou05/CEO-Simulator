export async function digest(text: string) {
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))
  return Array.from(new Uint8Array(bytes), (n) => n.toString(16).padStart(2, '0')).join('')
}

// Offsets refer to UTF-16 code units. Preserve even unpaired surrogates
// when comparing the original reply to a later synchronized version.
export const replyDigest = (text: string) => digest(JSON.stringify(text))
