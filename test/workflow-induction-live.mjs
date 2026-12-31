import assert from 'node:assert/strict'
import { Codex } from '../server/codex.mjs'
import { Coordinator } from '../server/coordinator.mjs'
import { Store } from '../server/store.mjs'
import { induceWorkflow, workflowPayload } from '../server/workflow-induction.mjs'

if (process.argv.length !== 3 || process.argv[2] !== '--live') {
  console.log('Use --live for one Default Codex turn with two synthetic examples.')
  process.exit(0)
}

const examples = [
  {
    request: 'Compare the Cedar warehouse manifest against returns. Group discrepancies by reason.',
    result: 'Damaged cartons with missing receipts flagged first. Two quantity discrepancies remain.',
  },
  {
    request: 'Reconcile Harbor returns with the warehouse manifest. Group discrepancies by reason.',
    result: 'Missing receipts flagged first. Four damaged cartons and one quantity discrepancy.',
  },
].map((fields, i) => ({
  ...fields,
  id: 'sample-' + i,
  at: i,
  operation: 'desk',
  provider: 'codex',
  correction: 'Flag missing receipts first.',
  outcome: 'applied',
  steps: ['request.sent', 'result.received', 'change.applied'],
}))
const approved = workflowPayload(examples)
const db = new Store(':memory:')
const client = new Codex()
let workspace
try {
  await client.connect()
  assert.ok(client.signedIn && client.accountDefault, 'Default Codex is unavailable.')
  workspace = new Coordinator(db, client)
  let count = 0
  const proposal = await induceWorkflow(workspace, AbortSignal.timeout(120000), {
    account: 'default',
    examples,
    beforeSend: () => assert.deepEqual(workflowPayload(examples), approved),
    onDispatch: () => count++,
  })
  assert.equal(count, 1)
  assert.ok(proposal, 'No supported pattern returned.')
  assert.match(proposal.inputs.join(' '), /manifest/i)
  assert.match(proposal.steps.join(' '), /discrepanc/i)
  assert.match([...proposal.steps, ...proposal.preferences].join(' '), /receipts?/i)
  assert.doesNotMatch(JSON.stringify(proposal), /cedar|harbor|cartons|quantity/i)
  console.log(proposal)
} finally {
  workspace?.ci.close()
  await workspace?.checks.close()
  client.close()
  db.close()
}
