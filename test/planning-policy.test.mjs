import assert from 'node:assert/strict'
import test from 'node:test'
import { Planning } from '../server/missions/planning.mjs'
import { proposalSchema } from '../server/missions/proposals.mjs'

const plan = { id: 'design', planOnly: true }
const ordinary = { id: 'review' }

function workspace(id = 'lead') {
  return {
    thread: { id },
    sandbox: {
      type: 'workspaceWrite',
      writableRoots: ['/fixtures/extra'],
      networkAccess: false,
      excludeTmpdirEnvVar: true,
      excludeSlashTmp: false,
    },
    approvalPolicy: 'on-request',
    approvalsReviewer: 'user',
  }
}

function locked(id = 'lead') {
  return {
    thread: { id },
    sandbox: { type: 'readOnly', networkAccess: false },
    approvalPolicy: 'never',
    approvalsReviewer: 'user',
  }
}

const restore = ({ sandbox, approvalPolicy, approvalsReviewer }) => ({
  sandboxPolicy: sandbox,
  approvalPolicy,
  approvalsReviewer,
})

test('planning uses only the strict schema and read-only overrides until an ordinary turn acknowledges restoration', () => {
  const policy = new Planning()
  const baseline = workspace()
  policy.capture('lead', baseline)
  assert.deepEqual(policy.forTurn('lead', ordinary), {})
  const settings = policy.forTurn('lead', plan)
  assert.deepEqual(settings, {
    sandboxPolicy: { type: 'readOnly', networkAccess: false },
    approvalPolicy: 'never',
    outputSchema: proposalSchema,
  })
  policy.accepted('lead', plan, settings)
  assert.deepEqual(policy.forTurn('lead', ordinary), restore(baseline))
  // The first reset timed out. An ordinary retry needs the same reset.
  const retry = policy.forTurn('lead', ordinary)
  assert.deepEqual(retry, restore(baseline))
  policy.accepted('lead', ordinary, retry)
  assert.deepEqual(policy.forTurn('lead', ordinary), {})
})

test('same-process resume after interruption never replaces the original policy with planning settings', () => {
  const policy = new Planning()
  policy.capture('lead', workspace())
  policy.forTurn('lead', plan)
  // No start acknowledgement. Codex may already have adopted read-only.
  policy.capture('lead', locked())
  const settings = policy.forTurn('lead', ordinary)
  assert.deepEqual(settings, restore(workspace()))
  policy.forTurn('lead', plan)
  policy.accepted('lead', ordinary, settings)
  policy.capture('lead', locked())
  assert.deepEqual(policy.forTurn('lead', ordinary), restore(workspace()))
  policy.accepted('lead', ordinary)
  assert.deepEqual(policy.forTurn('lead', ordinary), {})
})

test('restricted baselines, exact granular settings and forked threads remain independent', () => {
  const policy = new Planning()
  const original = locked('fork')
  original.approvalPolicy = {
    granular: {
      sandbox_approval: false,
      rules: true,
      skill_approval: true,
      request_permissions: false,
      mcp_elicitations: true,
    },
  }
  original.approvalsReviewer = 'auto_review'
  const expected = structuredClone(restore(original))
  policy.capture('lead', workspace())
  policy.capture('fork', original)
  original.approvalPolicy.granular.rules = false
  original.sandbox.networkAccess = true
  policy.forTurn('fork', plan)
  assert.deepEqual(policy.forTurn('lead', ordinary), {})
  policy.forTurn('lead', plan)
  const request = policy.forTurn('fork', ordinary)
  assert.deepEqual(request, expected)
  request.approvalPolicy.granular.sandbox_approval = true
  request.sandboxPolicy.networkAccess = true
  assert.deepEqual(policy.forTurn('fork', ordinary), expected)
  assert.deepEqual(policy.forTurn('lead', ordinary), restore(workspace()))
})

test('a late start acknowledgement cannot clear a newer retry, peer delivery or another connection', () => {
  const policy = new Planning()
  policy.capture('lead', workspace())
  policy.forTurn('lead', plan)
  const first = policy.forTurn('lead', ordinary)
  const second = policy.forTurn('lead', ordinary)
  policy.accepted('lead', ordinary, first)
  policy.accepted('lead', { ...ordinary }, second)
  assert.deepEqual(policy.forTurn('lead'), restore(workspace()))
  const oldDelivery = policy.forTurn('lead')
  policy.clear()
  policy.accepted('lead', undefined, oldDelivery)
  assert.throws(() => policy.forTurn('lead', plan))
  assert.deepEqual(policy.forTurn('lead', ordinary), {})
  const restricted = { ...locked(), approvalPolicy: 'untrusted', approvalsReviewer: 'guardian_subagent' }
  policy.capture('lead', restricted)
  policy.forTurn('lead', plan)
  const retry = policy.forTurn('lead')
  assert.deepEqual(retry, restore(restricted))
  policy.accepted('lead', undefined, oldDelivery)
  const live = policy.forTurn('lead')
  assert.deepEqual(live, restore(restricted))
  policy.accepted('lead', undefined, live)
  assert.deepEqual(policy.forTurn('lead'), {})
})

test('a read-only worker stays read-only and built-in workspace settings round-trip without guessed defaults', () => {
  for (const base of [
    { ...locked(), activePermissionProfile: { id: ':read-only', extends: null } },
    { ...workspace(), activePermissionProfile: { id: ':workspace', extends: null } },
    { ...locked(), sandbox: { type: 'readOnly', networkAccess: true }, activePermissionProfile: null },
  ]) {
    const policy = new Planning()
    policy.capture('lead', base)
    const read = policy.forTurn('lead', plan)
    assert.equal(read.sandboxPolicy.networkAccess, false)
    assert.deepEqual(policy.forTurn('lead', ordinary), restore(base))
  }
})

test('missing, mismatched or unsupported policies block only planning before any overrides', () => {
  const policy = new Planning()
  assert.throws(() => policy.forTurn('lead', plan), /sandbox/)
  const valid = workspace()
  const invalid = [
    undefined,
    {},
    { ...valid, thread: undefined },
    workspace('different'),
    { ...valid, approvalPolicy: 'always' },
    { ...valid, approvalPolicy: { granular: {} } },
    { ...valid, approvalsReviewer: 'other' },
    { ...valid, approvalsReviewer: undefined },
    { ...valid, activePermissionProfile: { id: 'custom', extends: ':workspace' } },
    { ...valid, activePermissionProfile: { id: ':read-only', extends: null } },
    { ...valid, activePermissionProfile: { id: ':workspace', extends: 'restricted' } },
    { ...valid, activePermissionProfile: { id: ':workspace', extends: null, restrictions: [] } },
    ...[
      undefined,
      'workspace-write',
      { type: 'dangerFullAccess' },
      { type: 'externalSandbox', networkAccess: 'disabled' },
      { type: 'readOnly' },
      { type: 'readOnly', networkAccess: false, customAccess: true },
      { type: 'workspaceWrite', networkAccess: false },
      { ...valid.sandbox, writableRoots: ['relative'] },
      { ...valid.sandbox, writableRoots: ['/tmp/\0bad'] },
      { ...valid.sandbox, networkAccess: 'false' },
      { ...valid.sandbox, excludeSlashTmp: undefined },
    ].map((sandbox) => ({ ...valid, sandbox })),
  ]
  for (const response of invalid) {
    policy.capture('lead', valid)
    policy.capture('lead', response)
    assert.throws(() => policy.forTurn('lead', plan), /sandbox/, JSON.stringify(response))
    assert.deepEqual(policy.forTurn('lead', ordinary), {})
  }
})
