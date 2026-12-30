import { paneWalkthrough } from '../test/helpers/pane-walkthrough.mjs'

if (process.argv[2] === '--live') {
  await paneWalkthrough({ live: true })
  console.log(
    'Default Codex compared two synthetic documents. Citations, selective editing, resize, undo and draft recovery passed.',
  )
} else {
  console.log('Build Relay and pass --live to send one synthetic two-document request to Default Codex.')
}
