import { checkedAssignment } from '../test/helpers/checked-assignment.mjs'

if (process.argv.length === 3 && process.argv[2] === '--live') {
  await checkedAssignment({ live: true })
  console.log(
    'One live assignment, local fixture commit, failed check, retry, acceptance and restart passed.',
  )
} else console.log('Build Relay and pass --live for one Default Codex assignment in a disposable repository.')
