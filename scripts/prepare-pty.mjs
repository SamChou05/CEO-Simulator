// The macOS node-pty package may ship its spawn helper without the executable bit.
import { chmodSync, existsSync, lstatSync } from 'node:fs'
if (process.platform === 'darwin') {
  const helper = new URL(
    '../node_modules/node-pty/prebuilds/darwin-' + process.arch + '/spawn-helper',
    import.meta.url,
  )
  if (existsSync(helper)) {
    const file = lstatSync(helper)
    if (file.isFile() && !(file.mode & 0o100)) chmodSync(helper, (file.mode & 0o777) | 0o100)
  }
}
