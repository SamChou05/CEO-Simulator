// This fake gh is installed in the test host's temporary HOME only. Persist the
// remote simulation separately from SQLite so a restart can replay each side.
import { readFileSync, writeFileSync } from 'node:fs'
import { join, delimiter } from 'node:path'

function fake() {
  const fs = require('node:fs')
  const path = require('node:path')
  const assert = require('node:assert/strict')
  const file = path.join(process.env.HOME, 'remote.json')
  const r = JSON.parse(fs.readFileSync(file, 'utf8'))
  const [api, endpoint, ...args] = process.argv.slice(2)
  const body = JSON.parse(fs.readFileSync(0, 'utf8'))
  const method = args[args.indexOf('--method') + 1]
  assert.equal(api, 'api')
  assert.deepEqual(args, ['--hostname', 'github.com', '--method', method, '--input', '-'])
  const repo = {
    id: 'r',
    nameWithOwner: 'example/checkout',
    isArchived: false,
    defaultBranchRef: { name: 'trunk', target: { oid: r.base } },
    ref: { name: 'main', target: { oid: r.head } },
    pullRequests: { nodes: [], pageInfo: { hasNextPage: false } },
  }
  const pr = {
    id: 'pr',
    number: 34,
    title: r.title,
    updatedAt: '2026-12-01T00:00:00Z',
    headRefName: 'main',
    baseRefName: 'trunk',
    headRefOid: r.head,
    baseRefOid: r.base,
    headRepository: { id: 'r' },
    isDraft: false,
    reviewDecision: 'APPROVED',
    mergeStateStatus: 'CLEAN',
    commits: {
      nodes: [
        {
          commit: {
            oid: r.head,
            statusCheckRollup: r.failure
              ? {
                  state: 'FAILURE',
                  contexts: {
                    pageInfo: { hasNextPage: false },
                    nodes: [{ id: 'ci-regression', status: 'COMPLETED', conclusion: 'FAILURE' }],
                  },
                }
              : { state: 'SUCCESS' },
          },
        },
      ],
    },
  }
  let output
  if (endpoint === 'graphql' && body.query.startsWith('query ConfirmRelayMerge')) {
    assert.equal(r.merged, true)
    assert.deepEqual(body.variables, { owner: 'example', repo: 'checkout', number: 34 })
    output = {
      data: {
        repository: {
          nameWithOwner: repo.nameWithOwner,
          pullRequest: {
            merged: true,
            baseRefName: 'trunk',
            headRefOid: r.head,
            mergeCommit: { oid: 'f'.repeat(40), parents: { nodes: [{ oid: r.base }, { oid: r.head }] } },
          },
        },
      },
    }
  } else if (endpoint === 'graphql') {
    assert.equal(method, 'POST')
    assert.match(body.query, /^query RelayDelivery/)
    assert.deepEqual(body.variables, {
      owner: 'example',
      repo: 'checkout',
      head: 'main',
      ref: 'refs/heads/main',
    })
    if (r.published) repo.pullRequests.nodes.push(pr)
    output = { data: { viewer: { login: 'tester', id: 'viewer' }, repository: repo } }
  } else if (endpoint === 'repos/example/checkout/pulls') {
    assert.equal(method, 'POST')
    assert.ok(!r.published)
    assert.equal(body.head, 'main')
    assert.equal(body.base, 'trunk')
    assert.ok(body.body.includes(r.head))
    r.title = body.title
    r.published = true
    const repo = { full_name: 'example/checkout' }
    output = {
      number: 34,
      state: 'open',
      head: { ref: 'main', sha: r.head, repo },
      base: { ref: 'trunk', sha: r.base, repo },
    }
  } else {
    assert.equal(endpoint, 'repos/example/checkout/pulls/34/merge')
    assert.equal(method, 'PUT')
    assert.ok(r.published && !r.merged)
    assert.deepEqual(body, { sha: r.head, merge_method: 'merge' })
    r.merged = true
    output = { merged: true, sha: 'f'.repeat(40) }
  }
  r.calls.push(endpoint)
  fs.writeFileSync(file, JSON.stringify(r))
  console.log(JSON.stringify(output))
}

export function fakeGitHub(relay, base, head) {
  const path = join(relay.home, 'remote.json')
  writeFileSync(path, JSON.stringify({ base, head, calls: [] }), { flag: 'wx' })
  writeFileSync(join(relay.home, 'gh'), '#!/usr/bin/env node\n(' + fake.toString() + ')()\n', {
    flag: 'wx',
    mode: 0o700,
  })
  relay.env.PATH = relay.home + delimiter + relay.env.PATH
  const read = () => JSON.parse(readFileSync(path, 'utf8'))
  read.advance = (fields) => writeFileSync(path, JSON.stringify({ ...read(), ...fields }))
  return read
}
