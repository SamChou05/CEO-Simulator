// The app owns the only writer. A normal quit and an unexpected app exit
// both close it. Give server/index.mjs time to finish its SIGTERM cleanup.
process.stdin.once('end', () => {
  setTimeout(() => process.exit(1), 8000).unref()
  process.kill(process.pid, 'SIGTERM')
})
process.stdin.resume()
