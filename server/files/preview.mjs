import { constants } from 'node:fs'
import { lstat, open, realpath } from 'node:fs/promises'
import { dirname, join } from 'node:path'

const previewLimit = 256 * 1024
const blockedNames = [
  /^(?:\.git|git~1|\.ssh|\.gnupg|\.aws|\.azure|\.kube|\.docker|\.config|\.relay|\.codex|\.direnv|\.vault)$/,
  /^\.(?:npmrc|yarnrc|pnpmrc|pypirc|netrc|authinfo|htpasswd|sentryclirc|git-credentials|gitconfig|token)(?:$|[._~-])/,
  /^(?:id_(?:rsa|dsa|ecdsa|ed25519|xmss)|auth\.json|kubeconfig|workspace\.sqlite)(?:$|[._~-])/,
  /^(?:api[-_]?keys?|(?:access[-_]?)?tokens?)\.(?:txt|json|ya?ml|toml|ini|conf)$/,
  /(?:^|[._-])(?:secrets?|credentials?|service[-_]?account(?:[-_]?key)?|private[-_]?key|passwords?)(?:$|[._~-])/,
  /\.(?:env(?:rc)?|pem|key|p8|p12|pfx|ppk|pkcs8|jks|keystore|kdbx|gpg|asc|ovpn|tfstate|tfvars)(?:$|[._~-])/,
]

// Require a literal, checkout-relative Git path. Check every component, including
// private directories. Git's UTF-8 replacement character can alias invalid names.
export function safePath(path) {
  if (
    typeof path !== 'string' ||
    !path ||
    Buffer.byteLength(path) > 4096 ||
    !path.isWellFormed() ||
    /^[a-z]:|[\\\x00-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069\ufffd]/i.test(path) ||
    credentials.some((rule) => rule.test(path))
  )
    return false
  return path.split('/').every((part) => {
    if (!part || part === '.' || part === '..') return false
    const name = part
      .normalize('NFKC')
      .toLowerCase()
      .replace(/\p{Cf}/gu, '')
      .replace(/[ .]+$/, '')
    return name && !blockedNames.some((rule) => rule.test(name))
  })
}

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

// Supplement private filenames with recognizable credentials in ordinary source.
// Reject the entire preview so selected lines cannot carry the detected value.
const credentials = [
  /-----BEGIN [A-Z0-9 ]{0,64}PRIVATE KEY(?: BLOCK)?-----/,
  /\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/,
  /\beyJ[\w-]{8,}\.[\w-]{8,}\.[\w-]{8,}/,
  /\b(?:gh[pousr]_|github_pat_|glpat-|sk-(?:proj-|ant-)?|sk_live_|xox[baprs]-|AIza)[a-z0-9_-]{16,}/i,
  /(?:\b|_)(?:api[_-]?key|access[_-]?token|client[_-]?secret|secret[_-]?(?:access[_-]?)?key|private[_-]?key|password|token|secret)\b["']?\s*[:=]\s*["'\x60][^"'\x60\r\n]{4,}/i,
  /^[ \t]*(?:export[ \t]+)?(?:[A-Z0-9]+_)*(?:API_KEY|TOKEN|SECRET|PASSWORD|SECRET_KEY|ACCESS_KEY|ACCESS_KEY_ID)[ \t]*[:=][ \t]*[\w+/-]{6,}/m,
  /^[ \t]*(?:export[ \t]+)?(?:[a-z0-9]+_)*(?:api[_-]?key|token|secret|password)[ \t]*=[ \t]*[\w+/-]{4,}[ \t]*(?:$|#)/im,
  /\bBearer[ \t]+[a-z0-9._+-]{12,}|:\/\/[^\s/:@]{1,128}:[^\s/@]{1,256}@/i,
]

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
  if (credentials.some((rule) => rule.test(sample))) throw new Error('Private content detected.')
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
