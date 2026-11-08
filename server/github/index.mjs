import { execFile } from 'node:child_process'
import { isAbsolute } from 'node:path'
import { promisify } from 'node:util'
import { queryFor, resultFor } from './query.mjs'

const execute = promisify(execFile)
const checkoutHint = 'Open a local Git checkout at its current path to read GitHub issues and pull requests.'
const originHint =
  'Use a GitHub.com origin such as https://github.com/owner/repo.git or git@github.com:owner/repo.git.'

export function environment(cli) {
  // Keep the host's gh account, but no repository, checkout or endpoint overrides.
  const auth = cli === 'gh' ? ['GH_TOKEN', 'GITHUB_TOKEN', 'GH_CONFIG_DIR'] : []
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([key]) => !/^(GIT|GH|GITHUB)_/i.test(key) || auth.includes(key)),
  )
  return {
    ...env,
    GIT_OPTIONAL_LOCKS: '0',
    GIT_NO_LAZY_FETCH: '1',
    GIT_TERMINAL_PROMPT: '0',
    GH_HOST: 'github.com',
    GH_NO_UPDATE_NOTIFIER: '1',
    GH_NO_EXTENSION_UPDATE_NOTIFIER: '1',
    GH_PROMPT_DISABLED: '1',
    GH_PAGER: '',
    PAGER: '',
    NO_COLOR: '1',
  }
}

export async function origin(cwd, run = execute) {
  const env = environment('git')
  async function git(args, hint) {
    try {
      const { stdout } = await run('git', ['--no-pager', '-c', 'core.fsmonitor=false', ...args], {
        cwd,
        env,
        timeout: 5000,
        maxBuffer: 16 * 1024,
        encoding: 'utf8',
      })
      return stdout.replace(/\r?\n$/, '')
    } catch {
      // Git may include a credential-bearing URL in diagnostics.
      throw new Error(hint)
    }
  }
  if ((await git(['rev-parse', '--show-toplevel'], checkoutHint)) !== cwd) throw new Error(checkoutHint)
  const url = await git(['remote', 'get-url', 'origin'], originHint)
  // Parse the raw spelling. URL normalization could silently collapse dot segments
  // or ignore credentials, control characters and other unexpected input.
  const match =
    /^(?:https:\/\/github\.com(?::443)?\/|ssh:\/\/git@github\.com(?::22)?\/|git@github\.com:)([a-z0-9][a-z0-9-]{0,38})\/([a-z0-9._-]{1,104})\/?$/i.exec(
      url,
    )
  const name = match?.[2].replace(/\.git$/i, '')
  if (!match || match[1].endsWith('-') || !name || name.length > 100 || /^\.{1,2}$/.test(name))
    throw new Error(originHint)
  return match[1] + '/' + name
}

function failure(error) {
  // Never forward raw stderr, command lines, GraphQL messages or tokens.
  const message = String(error?.stderr || '')
  if (error?.code === 'ENOENT')
    return 'Install GitHub CLI (gh) on the Relay host, check its PATH and sign in with gh auth login --hostname github.com.'
  if (error?.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER')
    return 'The response was too large. Open this repository on GitHub to inspect all the details.'
  if (error?.killed || error?.code === 'ETIMEDOUT')
    return 'GitHub CLI timed out. Check your connection and try again.'
  if (/rate limit|HTTP 429/i.test(message)) return 'GitHub reached its rate limit. Wait before refreshing.'
  if (/auth login|authenticate|authentication|bad credentials|HTTP 401|GH_TOKEN/i.test(message))
    return 'Sign in on the Relay host with gh auth login --hostname github.com and try again.'
  if (/forbidden|not found|could not resolve to|not accessible|HTTP 40[34]/i.test(message))
    return 'Check the GitHub origin and repository access for the account shown by gh auth status.'
  return 'Couldn’t read GitHub. Check your connection and gh auth status on the Relay host, then retry.'
}

export async function githubAction(p, a, run = execute) {
  if (!p || p.demo || typeof p.cwd !== 'string' || !isAbsolute(p.cwd)) throw new Error(checkoutHint)
  const query = queryFor(a)
  const repo = await origin(p.cwd, run)
  if (a.repo !== undefined && (typeof a.repo !== 'string' || a.repo.toLowerCase() !== repo.toLowerCase()))
    throw new Error('The GitHub origin changed. Check the project checkout and its origin before retrying.')
  const [owner, name] = repo.split('/')
  // `gh api graphql` uses POST for queries. Only static query operations are
  // allowed. No user-provided selection, endpoint, repository or CLI option.
  const args = [
    'api',
    'graphql',
    '--hostname',
    'github.com',
    '-f',
    'query=' + query,
    '-f',
    'owner=' + owner,
    '-f',
    'repo=' + name,
  ]
  if (a.type === 'githubDetail') args.push('-F', 'number=' + a.number)
  let output
  try {
    output = await run('gh', args, {
      env: environment('gh'),
      timeout: 20000,
      maxBuffer: 2 * 1024 * 1024,
      encoding: 'utf8',
    })
  } catch (error) {
    throw new Error(failure(error))
  }
  let response
  try {
    response = JSON.parse(output.stdout)
  } catch {
    throw new Error('GitHub CLI returned invalid JSON. Update gh and try again.')
  }
  if (response?.errors?.length || !response?.data?.repository)
    throw new Error('GitHub couldn’t read this repository. Check the origin and gh auth status, then retry.')
  const repository = response.data.repository
  if (
    typeof repository.nameWithOwner !== 'string' ||
    repository.nameWithOwner.toLowerCase() !== repo.toLowerCase()
  )
    throw new Error('GitHub returned a different repository. Check the origin for a rename or transfer.')
  return resultFor(repo, a, repository)
}
