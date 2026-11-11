// This helper owns exactly one foreground Serve session. Closing the IPC
// pipe on a parent crash also tears it down. Never reset shared Serve config.
import { execFileSync, spawn } from 'node:child_process'

function status(...args) {
  return JSON.parse(
    execFileSync('tailscale', [...args, 'status', '--json'], {
      timeout: 5000,
      maxBuffer: 8 * 1024 * 1024,
      stdio: ['ignore', 'pipe', 'ignore'],
    }),
  )
}

function occupied(config) {
  if (!config || typeof config !== 'object') return false
  return Object.entries(config).some(([key, value]) => /(^|:)9443$/.test(key) || occupied(value))
}

function start() {
  const port = Number(process.argv[2])
  if (!process.send || !Number.isInteger(port) || port < 1024 || port > 65535) process.exit(1)
  let cli
  let stopping = false
  const stop = () => {
    if (!cli) process.exit(1)
    if (stopping) return
    stopping = true
    cli.kill('SIGTERM')
    setTimeout(() => cli.kill('SIGKILL'), 3000).unref()
  }
  process.once('disconnect', stop)
  process.once('SIGTERM', stop)
  process.once('SIGINT', stop)
  const state = status()
  const self = state.Self
  const dns = self?.DNSName?.toLowerCase().replace(/\.$/, '')
  const login = state.User?.[self?.UserID]?.LoginName
  if (
    state.BackendState !== 'Running' ||
    !self?.Online ||
    self.Tags?.length ||
    !Number.isSafeInteger(self.UserID) ||
    !/^[a-z0-9-]+\.[a-z0-9-]+\.ts\.net$/.test(dns ?? '') ||
    !/^[A-Za-z0-9._+@-]{1,254}$/.test(login ?? '')
  )
    process.exit(1)
  const existing = status('serve') ?? {}
  if (typeof existing !== 'object' || Array.isArray(existing) || occupied(existing) || !process.connected)
    process.exit(1)

  const host = dns + ':9443'
  const target = 'http://127.0.0.1:' + port
  cli = spawn('tailscale', ['serve', '--https=9443', target], { stdio: ['ignore', 'pipe', 'ignore'] })
  cli.once('error', () => process.exit(1))
  cli.once('exit', () => process.exit(1))
  const timeout = setTimeout(stop, 20000)
  let output = ''
  cli.stdout.setEncoding('utf8')
  cli.stdout.on('data', (chunk) => {
    if (stopping) return
    output += chunk
    if (output.length > 8192 || output.includes('Available on the internet')) return stop()
    if (
      output.includes('Available within your tailnet:') &&
      output.includes('https://' + host) &&
      output.includes(target)
    ) {
      cli.stdout.removeAllListeners('data')
      clearTimeout(timeout)
      if (process.connected)
        process.send({ host, login }, (error) => {
          if (error) stop()
        })
      else stop()
    }
  })
}

start()
