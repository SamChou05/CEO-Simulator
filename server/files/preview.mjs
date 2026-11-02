import { privateText } from './private.mjs'
import { constants } from 'node:fs'
import { lstat, open, realpath } from 'node:fs/promises'
import { dirname, join } from 'node:path'

const previewLimit = 256 * 1024
export { safePath } from './path.mjs'

// Listing only inspects metadata. Share directory checks within a single listing,
// then validate again from scratch on every read.
export async function regularFile(target, parents = new Map()) {
  const parent = dirname(target)
  if (!parents.has(parent))
    parents.set(
      parent,
      realpath(parent).catch(() => undefined),
    )
  if ((await parents.get(parent)) !== parent) return
  const stat = await lstat(target, { bigint: true })
  if (stat.isFile() && stat.nlink === 1n) return stat
}

function preview(path, bytes, size) {
  const truncated = size > previewLimit
  const binary = { path, text: '', binary: true, truncated, size }
  let text, tail
  try {
    // Streaming omits an incomplete UTF-8 character at the preview boundary.
    const decoder = new TextDecoder('utf-8', { fatal: true })
    text = decoder.decode(bytes.subarray(0, previewLimit), { stream: truncated })
    // Look slightly beyond the boundary for credentials split by the cap.
    tail = truncated ? decoder.decode(bytes.subarray(previewLimit), { stream: bytes.length < size }) : ''
  } catch {
    return binary
  }
  if (/[\x00-\x08\x0b\x0e-\x1f\x7f]/.test(text)) return binary
  const sample = text + tail
  if (privateText(sample)) throw new Error('Private content detected.')
  return { path, text, binary: false, truncated, size }
}

export async function readPreview(cwd, path, budget) {
  const target = join(cwd, path)
  const before = await regularFile(target)
  if (!before) throw new Error('File unavailable.')
  // Darwin's O_NOFOLLOW_ANY (sys/fcntl.h) rejects links in any component.
  // It is mutually exclusive with O_NOFOLLOW and not exported by Node.
  const noLinks = process.platform === 'darwin' ? 0x20000000 : constants.O_NOFOLLOW
  const file = await open(target, constants.O_RDONLY | noLinks | constants.O_NONBLOCK)
  try {
    const stat = await file.stat({ bigint: true })
    if (!stat.isFile() || stat.nlink !== 1n || stat.dev !== before.dev || stat.ino !== before.ino)
      throw new Error('File changed.')
    // On Linux check the opened descriptor itself, even if a parent has moved
    // or been replaced between lstat and open. Never read via a reopened path.
    const actual = process.platform === 'linux' ? '/proc/self/fd/' + file.fd : target
    if ((await realpath(actual)) !== target) throw new Error('File moved.')
    const size = Number(stat.size)
    const length = Math.min(size, previewLimit + 512)
    // Search pays for all reads up front, including the credential lookahead
    // and files subsequently discarded for encoding, privacy or I/O errors.
    if (budget) {
      if (length > budget.remaining) return null
      budget.remaining -= length
    }
    const bytes = Buffer.alloc(length)
    const { bytesRead } = await file.read(bytes, 0, bytes.length, 0)
    if (bytesRead !== bytes.length) throw new Error('File changed.')
    return preview(path, bytes, size)
  } finally {
    await file.close()
  }
}
