import { discussionUrl } from './ref.mjs'

const rows = 30
const labels = 8
const checks = 20
const reviews = 8
const threadLimit = 8
const commentLimit = 2
const fields = `
  number title state updatedAt author { login }
  labels(first: ${labels}) { nodes { name } pageInfo { hasNextPage } }
`
const contexts = `contexts(first: ${checks}) {
  pageInfo { hasNextPage }
  nodes {
    ... on CheckRun { id name status conclusion }
    ... on StatusContext { id context state }
  }
}`
const pullFields = (detail) => `
  isDraft headRefName headRefOid baseRefName mergeStateStatus reviewDecision
  commits(last: 1) {
    nodes { commit { oid statusCheckRollup { state ${detail ? contexts : ''} } } }
  }
`
const feedback = `reviews(last: ${reviews}) {
  pageInfo { hasPreviousPage }
  nodes { author { login } state body submittedAt commit { oid } }
}
reviewThreads(first: ${threadLimit}) {
  totalCount
  pageInfo { hasNextPage }
  nodes {
    id path line originalLine diffSide isOutdated isResolved
    comments(first: ${commentLimit}) {
      totalCount
      pageInfo { hasNextPage }
      nodes { author { login } body url }
    }
  }
}`
const order = `first: ${rows}, orderBy: {field: UPDATED_AT, direction: DESC}`
const validNumber = (n) => Number.isInteger(n) && n > 0 && n <= 2147483647
const validOid = (value) => typeof value === 'string' && /^[a-f0-9]{40}$/i.test(value)

export function queryFor(a) {
  if (a?.type === 'githubList') {
    if (a.state !== undefined && !['open', 'closed'].includes(a.state))
      throw new Error('Choose open or closed items.')
    const closed = a.state === 'closed'
    return `query RelayList($owner: String!, $repo: String!) {
      repository(owner: $owner, name: $repo) {
        nameWithOwner
        issues(${order}, states: [${closed ? 'CLOSED' : 'OPEN'}]) {
          pageInfo { hasNextPage }
          nodes { ${fields} }
        }
        pullRequests(${order}, states: [${closed ? 'CLOSED, MERGED' : 'OPEN'}]) {
          pageInfo { hasNextPage }
          nodes { ${fields} ${pullFields(false)} }
        }
      }
    }`
  }
  if (a?.type !== 'githubDetail') throw new Error('Unknown GitHub action.')
  if (!['issue', 'pr'].includes(a.kind) || !validNumber(a.number))
    throw new Error('Choose a valid issue or pull request number.')
  return `query RelayDetail($owner: String!, $repo: String!, $number: Int!) {
    repository(owner: $owner, name: $repo) {
      nameWithOwner
      ${a.kind === 'issue' ? 'issue' : 'pullRequest'}(number: $number) {
        ${fields} body
        ${a.kind === 'pr' ? pullFields(true) + feedback : ''}
      }
    }
  }`
}

const invalid = 'GitHub returned incomplete data. Refresh or check repository access with gh auth status.'
const enumValue = (s) => (typeof s === 'string' && /^[A-Z_]{1,40}$/.test(s) ? s : undefined)
function nodes(connection) {
  if (connection == null) return []
  if (!Array.isArray(connection.nodes)) throw new Error(invalid)
  return connection.nodes.filter(Boolean)
}

function cleanText(value) {
  return value.replace(/\r\n?/g, '\n').replace(/[\p{Bidi_Control}\x00-\x08\x0B-\x1F\x7F-\x9F]/gu, '')
}

function inlineThread(node, prUrl) {
  const rows = node.comments?.nodes
  if (
    typeof node.path !== 'string' ||
    typeof node.isResolved !== 'boolean' ||
    typeof node.isOutdated !== 'boolean' ||
    !Array.isArray(rows) ||
    typeof rows[0]?.body !== 'string'
  )
    return

  let partial = node.comments.pageInfo?.hasNextPage !== false || rows.length > commentLimit
  function excerpt(value, limit, multiline = false) {
    const clean = cleanText(value)
    // Spaces in file paths are significant. Keep them even in metadata.
    const content = multiline ? clean : clean.replace(/[\n\t\u2028\u2029]/g, ' ')
    const clipped = content.slice(0, limit).toWellFormed()
    partial ||= clipped !== (multiline ? value.replace(/\r\n?/g, '\n') : value)
    return clipped
  }
  const path = excerpt(node.path, 512)
  if (!path.trim()) return
  const thread = { id: node.id, path, resolved: node.isResolved, outdated: node.isOutdated, comments: [] }
  for (const field of ['line', 'originalLine']) {
    if (validNumber(node[field])) thread[field] = node[field]
    else if (node[field] != null) partial = true
  }
  if (['LEFT', 'RIGHT'].includes(node.diffSide)) thread.side = node.diffSide
  else partial = true

  // Never use a reply as the root or forward an arbitrary provider URL.
  const link = discussionUrl(prUrl, rows[0].url)
  if (link) thread.url = link
  else partial = true
  for (const row of rows.slice(0, commentLimit)) {
    if (typeof row?.body !== 'string') {
      partial = true
      continue
    }
    const login = row.author?.login
    const author = typeof login === 'string' ? excerpt(login, 80) : ''
    if (row.author != null && !author) partial = true
    thread.comments.push({ author: author || 'ghost', body: excerpt(row.body, 800, true) })
  }
  const count = node.comments.totalCount
  if (validNumber(count) && count > thread.comments.length) {
    thread.commentCount = count
    partial = true
  }
  return { ...thread, partial }
}

function inlineThreads(connection, prUrl) {
  if (connection === undefined) return {}
  if (!Array.isArray(connection?.nodes)) return { threadsPartial: true }
  const rows = connection.nodes.slice(0, threadLimit)
  let threadsPartial = connection.pageInfo?.hasNextPage !== false || connection.nodes.length > threadLimit
  const threads = []
  for (const row of rows) {
    // Ambiguous identities cannot be matched safely after a manual refresh.
    if (
      typeof row?.id !== 'string' ||
      !/^[a-zA-Z0-9_+/:=-]{1,128}$/.test(row.id) ||
      rows.filter((other) => other?.id === row.id).length !== 1
    ) {
      threadsPartial = true
      continue
    }
    const thread = inlineThread(row, prUrl)
    if (thread) threads.push(thread)
    threadsPartial ||= !thread || thread.partial
  }
  const count = connection.totalCount
  return validNumber(count) && count > threads.length
    ? { threads, threadsPartial: true, threadCount: count }
    : { threads, threadsPartial }
}

function itemFor(repo, kind, node, detail) {
  const states = kind === 'pr' ? ['OPEN', 'CLOSED', 'MERGED'] : ['OPEN', 'CLOSED']
  if (
    !validNumber(node?.number) ||
    typeof node.title !== 'string' ||
    !states.includes(node.state) ||
    typeof node.updatedAt !== 'string' ||
    !Number.isFinite(Date.parse(node.updatedAt))
  )
    throw new Error(invalid)
  const tags = nodes(node.labels)
  let truncated = !!node.labels?.pageInfo?.hasNextPage || tags.length > labels
  // Strip display controls before presentation or inclusion in a task draft.
  // Keep metadata on a single line, and flag any omitted text in the detail.
  function text(value, limit, multiline = false) {
    if (typeof value !== 'string') return ''
    const clean = cleanText(value)
    const content = multiline ? clean : clean.replace(/\s+/g, ' ').trim()
    truncated ||= content.length > limit
    return content.slice(0, limit)
  }
  const login = (author) => text(author?.login, 80) || 'ghost'
  const item = {
    kind,
    number: node.number,
    title: text(node.title, 256),
    url: `https://github.com/${repo}/${kind === 'issue' ? 'issues' : 'pull'}/${node.number}`,
    state: node.state,
    author: login(node.author),
    updatedAt: new Date(node.updatedAt).toISOString(),
    labels: tags
      .slice(0, labels)
      .map((label) => text(label.name, 64))
      .filter(Boolean),
  }
  if (detail) item.body = text(node.body, 6000, true)
  if (kind === 'issue') return detail ? { ...item, truncated } : item

  item.draft = node.isDraft === true
  item.head = text(node.headRefName, 256)
  item.base = text(node.baseRefName, 256)
  item.mergeState = enumValue(node.mergeStateStatus)
  item.reviewDecision = enumValue(node.reviewDecision)
  // Never label another revision's checks as evidence for this PR head.
  const oid = node.headRefOid
  const commit = nodes(node.commits)[0]?.commit
  const rollup = validOid(oid) && commit?.oid === oid ? commit.statusCheckRollup : null
  item.checksState = enumValue(rollup?.state)
  if (validOid(oid)) item.oid = oid
  if (!detail) return item
  const statuses = nodes(rollup?.contexts)
  const feedback = nodes(node.reviews)
  // Only opaque node IDs, never provider-supplied destinations. Ambiguous
  // IDs must not appear to disambiguate two jobs with the same display name.
  const visible = statuses.slice(0, checks)
  item.checks = visible.map((run) => ({
    name: text(run.name || run.context, 160),
    state: enumValue(run.conclusion || run.status || run.state) || 'UNKNOWN',
    ...(typeof run.id === 'string' &&
      run.id.length <= 128 &&
      /^[A-Za-z0-9][A-Za-z0-9_+/-]*={0,2}$/.test(run.id) &&
      visible.filter((row) => row.id === run.id).length === 1 && { id: run.id }),
  }))
  item.reviews = feedback
    .slice(-reviews)
    .reverse()
    .map((review) => ({
      author: login(review.author),
      state: enumValue(review.state) || 'UNKNOWN',
      body: text(review.body, 1000, true),
      ...(validOid(review.commit?.oid) && { oid: review.commit.oid }),
      ...(typeof review.submittedAt === 'string' &&
        Number.isFinite(Date.parse(review.submittedAt)) && {
          submittedAt: new Date(review.submittedAt).toISOString(),
        }),
    }))
  item.truncated =
    truncated ||
    !!rollup?.contexts?.pageInfo?.hasNextPage ||
    statuses.length > checks ||
    (rollup?.contexts && statuses.length !== rollup.contexts.nodes.length) ||
    !!node.reviews?.pageInfo?.hasPreviousPage ||
    feedback.length > reviews
  return { ...item, ...inlineThreads(node.reviewThreads, item.url) }
}

export function resultFor(repo, action, data) {
  if (action.type === 'githubDetail') {
    const node = action.kind === 'issue' ? data.issue : data.pullRequest
    if (node?.number !== action.number)
      throw new Error('This issue or pull request is unavailable. Refresh the list and try again.')
    if (action.trackedRepair) {
      const commit = node.commits?.nodes?.[0]?.commit
      const statuses = commit?.statusCheckRollup?.contexts
      if (
        node.isDraft !== false ||
        !validOid(node.headRefOid) ||
        node.headRefOid !== commit?.oid ||
        statuses?.pageInfo?.hasNextPage !== false ||
        !Array.isArray(statuses.nodes) ||
        statuses.nodes.some((row) => !row || (row.conclusion && row.status !== 'COMPLETED'))
      )
        throw new Error('Refresh the pull request and review its complete check results.')
    }
    return { repo, item: itemFor(repo, action.kind, node, true) }
  }
  const { issues, pullRequests } = data
  if (!Array.isArray(issues?.nodes) || !Array.isArray(pullRequests?.nodes)) throw new Error(invalid)
  const items = [
    ...issues.nodes.slice(0, rows).map((node) => itemFor(repo, 'issue', node, false)),
    ...pullRequests.nodes.slice(0, rows).map((node) => itemFor(repo, 'pr', node, false)),
  ]
  items.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt) || b.number - a.number)
  const truncated = [issues, pullRequests].some((c) => c.pageInfo?.hasNextPage || c.nodes.length > rows)
  return { repo, items, truncated }
}
