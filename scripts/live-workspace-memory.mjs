import { memoryWalkthrough } from '../test/helpers/memory-walkthrough.mjs'

if (process.argv[2] === '--live') {
  const { baseline, response } = await memoryWalkthrough({ live: true })
  console.log('Without memory', baseline)
  console.log('With the shared preference', response)
  console.log('Two synthetic documents, restart, source checks, draft retention and revocation passed.')
} else console.log('Pass --live to send two synthetic requests through Default Codex.')
