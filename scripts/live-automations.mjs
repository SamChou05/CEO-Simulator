import { weeklyReport } from '../test/helpers/weekly-report.mjs'

if (process.argv[2] === '--live') {
  await weeklyReport()
  console.log(
    'Default Codex prepared a scheduled three-bullet report from synthetic inputs. Disable, restart and draft recovery passed.',
  )
} else
  console.log(
    'Build Relay and pass --live for one scheduled Default Codex request using synthetic weekly reports.',
  )
