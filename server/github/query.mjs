const rows = 30
const labels = 8
const checks = 20
const reviews = 8
const fields = `
  number title state updatedAt author { login }
  labels(first: ${labels}) { nodes { name } pageInfo { hasNextPage } }
`
const contexts = `contexts(first: ${checks}) {
  pageInfo { hasNextPage }
  nodes {
    ... on CheckRun { name status conclusion }
    ... on StatusContext { context state }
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
    const clean = value.replace(/\r\n?/g, '\n').replace(/[\p{Bidi_Control}\x00-\x08\x0B-\x1F\x7F-\x9F]/gu, '')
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
  item.checks = statuses.slice(0, checks).map((run) => ({
    name: text(run.name || run.context, 160),
    state: enumValue(run.conclusion || run.status || run.state) || 'UNKNOWN',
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
    !!node.reviews?.pageInfo?.hasPreviousPage ||
    feedback.length > reviews
  return item
}

export function resultFor(repo, action, data) {
  if (action.type === 'githubDetail') {
    const node = action.kind === 'issue' ? data.issue : data.pullRequest
    if (node?.number !== action.number)
      throw new Error('This issue or pull request is unavailable. Refresh the list and try again.')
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
