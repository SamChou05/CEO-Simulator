import { privateText } from './private.mjs'
const encoder = new TextEncoder()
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
    encoder.encode(path).length > 4096 ||
    !path.isWellFormed() ||
    /^[a-z]:|[\\\x00-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069\ufffd]/i.test(path) ||
    privateText(path)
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
