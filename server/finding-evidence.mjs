import { createHash } from 'node:crypto'
import { findingSourceTuple, resolveFindingSource } from './evidence.mjs'

// Validate a canonical snapshot on first use and whenever another recipient
// would see it. Correcting a task's goal must not refresh an older excerpt.
export function verifyFinding(p, evidence, target, recipient, previous) {
  if (evidence?.kind !== 'finding') return
  const workers = p.workers.filter((w) => w.id === recipient)
  if (workers.length !== 1 || workers[0].archived || target?.id !== recipient)
    throw new Error('Choose an active recipient by ID.')
  const prior = previous?.evidence
  const { source, text } = evidence
  if (
    previous?.worker === recipient &&
    prior?.kind === 'finding' &&
    prior.edited === false &&
    prior.text === text &&
    source?.project === p.id
  ) {
    const saved = findingSourceTuple(prior.source)
    if (findingSourceTuple(source).every((part, index) => part === saved[index])) return
  }

  const note = resolveFindingSource(p, evidence)
  if (!note || createHash('sha256').update(JSON.stringify(note.text), 'utf8').digest('hex') !== source.digest)
    throw new Error('The saved finding changed or is unavailable. Select it again or remove the reference.')
}
