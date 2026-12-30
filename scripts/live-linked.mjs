import { walkthrough } from '../test/helpers/linked-walkthrough.mjs'

if (process.argv[2] === '--live') {
  await walkthrough({ live: true })
  console.log(
    'Default Codex passed two turns with synthetic launch records, citations, selective approval, restart, undo and draft recovery.',
  )
} else {
  console.log('Build Relay and pass --live to send two synthetic requests to Default Codex.')
}
