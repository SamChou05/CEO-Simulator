import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { promisify } from 'node:util'
import { completedAttempt, timestamp } from '../attempt-evidence.mjs'
import { latestCheck, passingRun } from '../checks/requirements.mjs'
import { finalGeneration } from '../checks/final.mjs'
import { privateText } from '../files/private.mjs'
import { safePath } from '../files/preview.mjs'
import { git } from '../git.mjs'
import { requestDigest } from '../request-digest.mjs'
import { environment, origin } from './index.mjs'

const execute = promisify(execFile)
const stale = 'The pull request, account or revision changed. Preview delivery again.'
const uncertain =
  'The remote action may have completed. Relay could not verify it. Inspect the pull request and branches on GitHub before retrying.'
const validOid = (oid) => typeof oid === 'string' && /^[a-f0-9]{40}$/.test(oid)
const refName = (name) => typeof name === 'string' && /^[a-zA-Z0-9_][a-zA-Z0-9_./-]{0,199}$/.test(name)
const prNumber = (n) => Number.isSafeInteger(n) && n > 0 && n <= 2147483647

// Keep both draft text and diffs out of command lines, action receipts and logs.
async function api(path, method, body) {
  const child = execute('gh', ['api', path, '--hostname', 'github.com', '--method', method, '--input', '-'], {
    env: environment('gh'),
    timeout: 20000,
    maxBuffer: 256 * 1024,
    encoding: 'utf8',
  })
  child.child.stdin.on('error', () => {})
  child.child.stdin.end(JSON.stringify(body))
  return JSON.parse((await child).stdout)
}

const query = `query RelayDelivery($owner: String!, $repo: String!, $head: String!, $ref: String!) {
  viewer { login id }
  repository(owner: $owner, name: $repo) {
    id nameWithOwner isArchived isFork defaultBranchRef { name target { oid } }
    ref(qualifiedName: $ref) { name target { oid } }
    pullRequests(first: 2, states: [OPEN], headRefName: $head) {
      pageInfo { hasNextPage }
      nodes {
        id number title isDraft updatedAt headRepository { id } headRefName headRefOid baseRefName baseRefOid
        mergeStateStatus reviewDecision
        commits(last: 1) { nodes { commit { oid statusCheckRollup { state
        contexts(first: 50) { pageInfo { hasNextPage } nodes {
          ... on CheckRun { id status conclusion }
          ... on StatusContext { id state }
        } }
        } } } }
      }
    }
  }
}`

function accepted(p, id) {
  const rows = p.issues.filter((i) => i.id === id)
  const issue = rows[0]
  const receipt = issue?.acceptance
  const run = latestCheck(issue)
  const task = p.tasks.find((t) => t.id === issue?.task)
  const attempt = task?.attempts?.at(-1)
  if (
    p.demo ||
    !p.cwd ||
    rows.length !== 1 ||
    issue.kind !== 'review' ||
    issue.closed !== 'Accept result' ||
    !receipt?.finalCheck ||
    !run ||
    receipt.finalCheck !== run.id ||
    run.finalReview !== id ||
    !attempt ||
    task.status !== 'completed' ||
    task.worker !== issue.worker ||
    run.finalAttempt !== attempt.id ||
    receipt.attempt !== attempt.id ||
    !timestamp(receipt.at) ||
    !timestamp(issue.at) ||
    issue.at < attempt.endedAt ||
    run.startedAt < issue.at ||
    run.endedAt > receipt.at ||
    run.revision !== receipt.revision ||
    !validOid(run.revision) ||
    !refName(run.branch) ||
    attempt.after?.revision !== run.revision ||
    attempt.after?.branch !== run.branch ||
    attempt.after.dirty !== false ||
    attempt.cwd !== run.cwd ||
    completedAttempt(p, { task: issue.task, worker: issue.worker, turn: attempt.turn, attempt: attempt.id })
      ?.attempt !== attempt ||
    passingRun(p, issue, finalGeneration(p, task, issue, attempt)) !== run ||
    issue.delivery?.state === 'merged'
  )
    throw new Error('Choose an accepted result with a verified final check on a GitHub feature branch.')
  return { issue, run }
}

async function patchFor(run, base) {
  try {
    const ancestor = await git(run.cwd, ['--no-replace-objects', 'merge-base', base, run.revision])
    if (ancestor.trim() !== base || base === run.revision) throw new Error()
    const paths = await git(
      run.cwd,
      [
        '--no-replace-objects',
        'diff',
        '--name-only',
        '-z',
        '--no-renames',
        '--ignore-submodules=none',
        base,
        run.revision,
        '--',
      ],
      65536,
    )
    if (
      !paths.endsWith('\0') ||
      !paths
        .slice(0, -1)
        .split('\0')
        .every((path) => safePath(path))
    )
      throw new Error()
    const diff = await git(
      run.cwd,
      [
        '--no-replace-objects',
        'diff',
        '--no-ext-diff',
        '--no-textconv',
        '--no-color',
        '--no-renames',
        '--src-prefix=a/',
        '--dst-prefix=b/',
        '--ignore-submodules=none',
        base,
        run.revision,
        '--',
      ],
      512 * 1024,
    )
    if (
      !diff.trim() ||
      /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f\ufffd\p{Bidi_Control}]|\r(?!\n)|^Binary files /mu.test(diff) ||
      privateText(diff.replace(/^[+ -]/gm, ''))
    )
      throw new Error()
    return diff
  } catch {
    throw new Error(
      'Review a nonempty change based on the latest default branch. Integrate, retest and accept any new revision. Relay requires readable text changes under 512 KiB without private files.',
    )
  }
}

// The merge API pins the head but takes no expected base. Corroborate the
// actual destination and parents before recording the tested merge.
export async function verifyMerge(request, view, mergeCommit) {
  const [owner, repo] = view.repo.split('/')
  const result = await request('graphql', 'POST', {
    query: `query ConfirmRelayMerge($owner:String!, $repo:String!, $number:Int!) {
      repository(owner:$owner,name:$repo) {
        nameWithOwner
        pullRequest(number:$number) {
          merged baseRefName headRefOid
          mergeCommit { oid parents(first:3) { nodes { oid } } }
        }
      }
    }`,
    variables: { owner, repo, number: view.number },
  })
  const remote = result?.data?.repository
  const pr = remote?.pullRequest
  const parents = pr?.mergeCommit?.parents?.nodes
  if (
    result?.errors?.length ||
    remote?.nameWithOwner?.toLowerCase() !== view.repo.toLowerCase() ||
    pr?.merged !== true ||
    pr.baseRefName !== view.base ||
    pr.headRefOid !== view.revision ||
    pr.mergeCommit?.oid !== mergeCommit ||
    parents?.length !== 2 ||
    parents[0]?.oid !== view.baseOid ||
    parents[1]?.oid !== view.revision
  )
    throw new Error(uncertain)
}

export class PullDelivery {
  approvals = new Map()
  sending = new Set()
  constructor(coordinator, request = api) {
    this.c = coordinator
    this.request = request
  }

  async inspect(p, id, expectedRepo) {
    const { issue, run } = accepted(p, id)
    const repo = await origin(run.cwd)
    if ((expectedRepo && repo !== expectedRepo) || (issue.delivery && issue.delivery.repo !== repo))
      throw new Error(stale)
    const [owner, name] = repo.split('/')
    const head = run.branch
    let data
    try {
      const result = await this.request('graphql', 'POST', {
        query,
        variables: { owner, repo: name, head, ref: 'refs/heads/' + head },
      })
      if (result.errors?.length || !result.data?.repository) throw new Error()
      data = result.data
    } catch {
      throw new Error('Could not read the delivery branches. Check GitHub CLI sign-in and repository access.')
    }
    const remote = data.repository
    const base = remote.defaultBranchRef?.name
    const baseOid = remote.defaultBranchRef?.target?.oid
    if (
      !remote.id ||
      remote.isArchived !== false ||
      remote.nameWithOwner?.toLowerCase() !== repo.toLowerCase() ||
      !data.viewer?.id ||
      !data.viewer.login ||
      !validOid(baseOid) ||
      !refName(base) ||
      head === base
    )
      throw new Error('Choose a feature branch separate from the GitHub default branch.')
    if (remote.ref?.name !== head || remote.ref?.target?.oid !== run.revision)
      throw new Error(
        'The GitHub branch must already contain this exact tested commit. Push it separately, then refresh.',
      )
    const found = remote.pullRequests
    if (!Array.isArray(found?.nodes) || found.pageInfo?.hasNextPage !== false || found.nodes.length > 1)
      throw new Error('Multiple or uncertain pull requests. Check the branch on GitHub.')
    const pr = found.nodes[0]
    if (
      (found.nodes.length &&
        (!pr?.id ||
          !prNumber(pr.number) ||
          !pr.title ||
          !pr.updatedAt ||
          pr.headRepository?.id !== remote.id ||
          pr.headRefName !== head ||
          pr.headRefOid !== run.revision ||
          pr.baseRefOid !== baseOid ||
          pr.baseRefName !== base)) ||
      (issue.delivery &&
        (issue.delivery.number !== pr?.number ||
          issue.delivery.repo !== repo ||
          issue.delivery.revision !== run.revision ||
          issue.delivery.base !== base))
    )
      throw new Error('The pull request no longer matches the tested branches. Inspect it on GitHub.')
    const commit = pr?.commits?.nodes?.[0]?.commit
    const checks = commit?.oid === run.revision ? commit.statusCheckRollup?.state : undefined
    const ready =
      pr &&
      pr.isDraft === false &&
      pr.mergeStateStatus === 'CLEAN' &&
      checks === 'SUCCESS' &&
      pr.reviewDecision === 'APPROVED'
    const operation = !pr ? 'publish' : ready ? 'merge' : 'wait'
    const patch = await patchFor(run, baseOid)
    const title =
      pr?.title ||
      (await git(run.cwd, ['--no-replace-objects', 'log', '-1', '--format=%s', run.revision, '--']))
        .trim()
        .slice(0, 160)
    if (!title || privateText(title) || /[\x00-\x1f\p{Bidi_Control}]/u.test(title))
      throw new Error('Choose a commit with a readable subject.')
    const body = pr
      ? undefined
      : 'Verified in Relay on commit `' +
        run.revision +
        '`.\n\nThe local project check passed before acceptance.'
    const view = {
      operation,
      repo,
      head,
      base,
      baseOid,
      revision: run.revision,
      account: data.viewer.login,
      title,
      body,
      patch,
      number: pr?.number,
      checks,
      draft: pr?.isDraft,
      review: pr?.reviewDecision,
      mergeState: pr?.mergeStateStatus,
    }
    if (
      this.c.runtimeWrites.hold(p) ||
      !(await this.c.checks.matches(p, run)) ||
      (await origin(run.cwd)) !== repo ||
      accepted(p, id).run !== run
    )
      throw new Error(stale)
    const binding =
      pr &&
      requestDigest([
        p.id,
        id,
        run.id,
        remote.id,
        repo,
        data.viewer.id,
        pr.id,
        pr.number,
        head,
        run.revision,
        base,
        baseOid,
      ])
    const rollup = commit?.oid === run.revision ? commit.statusCheckRollup : undefined
    return {
      view,
      binding,
      rollup,
      // Independent of the local receipt, reviewer and signing-in account.
      repairScope: pr && requestDigest([remote.id, pr.id, run.revision]),
      run,
      digest: requestDigest([p.id, id, run.id, view, remote.id, data.viewer.id, pr]),
    }
  }

  async preview(p, a) {
    const inspection = await this.inspect(p, a.issue)
    const { view, digest } = inspection
    if (view.operation === 'wait') {
      const repair = await this.c.ci?.offer(p, a.issue, inspection)
      return repair ? { ...view, repair } : view
    }
    for (const [token, row] of this.approvals) if (row.expires < Date.now()) this.approvals.delete(token)
    if (this.approvals.size >= 100) this.approvals.delete(this.approvals.keys().next().value)
    const approval = randomUUID()
    this.approvals.set(approval, {
      digest,
      expires: Date.now() + 5 * 60_000,
      project: p.id,
      issue: a.issue,
      repo: view.repo,
      operation: view.operation,
    })
    return { ...view, approval }
  }

  async confirm(p, a) {
    const row = this.approvals.get(a.approval)
    if (
      !row ||
      row.project !== p.id ||
      row.issue !== a.issue ||
      a.operation !== row.operation ||
      row.expires < Date.now()
    )
      throw new Error(stale)
    this.approvals.delete(a.approval)
    const { run } = accepted(p, a.issue)
    const lock = (await origin(run.cwd)) + ':' + run.branch
    if (this.sending.has(lock))
      throw new Error('A delivery is already in progress. Refresh the pull request.')
    this.sending.add(lock)
    try {
      const { view, digest } = await this.inspect(p, a.issue, row.repo)
      if (digest !== row.digest || row.expires < Date.now() || this.c.runtimeWrites.hold(p))
        throw new Error(stale)
      const { repo, head, revision, base, baseOid, operation, title, body } = view
      const publish = operation === 'publish'
      const { issue } = accepted(p, a.issue)
      this.c.log(p, issue.worker, 'task', 'Approved GitHub ' + operation + ' · ' + repo, issue.task, revision)
      let number = view.number,
        mergeCommit
      try {
        const path = 'repos/' + repo + '/pulls'
        if (publish) {
          const result = await this.request(path, 'POST', { title, body, head, base })
          if (
            !prNumber(result.number) ||
            result.state !== 'open' ||
            result.head?.sha !== revision ||
            result.head.ref !== head ||
            result.base?.ref !== base ||
            result.base.sha !== baseOid ||
            [result.head, result.base].some((r) => r.repo?.full_name?.toLowerCase() !== repo.toLowerCase())
          )
            throw new Error()
          number = result.number
        } else {
          const result = await this.request(path + '/' + number + '/merge', 'PUT', {
            sha: revision,
            merge_method: 'merge',
          })
          if (result.merged !== true || !validOid(result.sha)) throw new Error()
          mergeCommit = result.sha
          await verifyMerge(this.request, view, mergeCommit)
        }
      } catch {
        throw new Error(uncertain)
      }
      const state = publish ? 'published' : 'merged'
      const delivery = {
        state,
        repo,
        head,
        base,
        number,
        revision,
        at: Date.now(),
        ...(mergeCommit && { mergeCommit }),
      }
      const current = p.issues.find((i) => i.id === issue.id)
      if (!current || current.acceptance?.finalCheck !== run.id) throw new Error(uncertain)
      current.delivery = delivery
      try {
        this.c.log(
          p,
          issue.worker,
          'task',
          'GitHub PR #' + number + ' ' + state,
          issue.task,
          mergeCommit || revision,
        )
      } catch {
        throw new Error(uncertain)
      }
      return delivery
    } finally {
      this.sending.delete(lock)
    }
  }
}
