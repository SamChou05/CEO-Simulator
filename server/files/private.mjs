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

// Also screen proposals typed into the browser before offering a patch or task.
export function privateText(text) {
  return credentials.some((rule) => rule.test(text))
}
