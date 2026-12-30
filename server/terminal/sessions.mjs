import { randomUUID } from 'node:crypto'
import { lstatSync } from 'node:fs'
import { isAbsolute, join } from 'node:path'
import { createRequire } from 'node:module'
import { dispatchBranches } from '../git.mjs'
import { answerVersion } from '../answer-version.mjs'
import { validClaudeDraft } from '../providers/claude/handoff.mjs'
import { interactiveLaunch } from '../providers/claude/interactive.mjs'
import { actionCatalog } from './actions.mjs'

const require = createRequire(import.meta.url)
const maxBuffer = 256 * 1024
const allowed = (n, min, max) => Number.isInteger(n) && n >= min && n <= max

export function scopeFor(projects, project, worker) {
  const p = projects.find((p) => p.id === project)
  if (!p || !p.cwd || p.demo) throw new Error('Open a local repository to use the terminal.')
  const w = worker && p.workers.find((w) => w.id === worker && !w.archived)
  if (w?.modules?.sandbox === 'no-checkout') throw new Error('This agent has no checkout.')
  if (worker && !w) throw new Error('Choose an active agent.')
  return { project: p.id, root: p.cwd, cwd: w?.cwd || p.cwd }
}

// A path and branch can be reused by another checkout between review and launch.
function checkoutIdentity(cwd) {
  return [cwd, join(cwd, '.git')]
    .map((path) => {
      const { dev, ino, birthtimeNs } = lstatSync(path, { bigint: true })
      return [dev, ino, birthtimeNs].join(':')
    })
    .join('/')
}

function dimensions({ cols, rows }) {
  if (!allowed(cols, 10, 500) || !allowed(rows, 2, 260)) throw new Error('Invalid terminal size.')
  return { cols, rows }
}

function launchShell(cwd, action, size, interactive) {
  if (interactive) {
    const { executable, args, env } = interactive
    return require('node-pty').spawn(executable, args, {
      name: 'xterm-256color',
      cwd,
      env: { ...env, COLORTERM: 'truecolor', TERM_PROGRAM: 'Relay' },
      ...size,
    })
  }
  const shell = isAbsolute(process.env.SHELL || '') ? process.env.SHELL : '/bin/sh'
  const args = action ? ['-c', action.launch] : ['-i']
  const env = Object.fromEntries(
    Object.entries(process.env).filter(
      ([key]) => !key.startsWith('GIT_') && !key.startsWith('RELAY_') && !key.startsWith('CODEX_'),
    ),
  )
  env.COLORTERM = 'truecolor'
  env.TERM_PROGRAM = 'Relay'
  return require('node-pty').spawn(shell, args, { name: 'xterm-256color', cwd, env, ...size })
}

class Session {
  id = randomUUID()
  buffer = ''
  exit = null
  stopping = false
  openedAt = Date.now()
  listeners = new Set()
  constructor(scope, pty, action, changed) {
    this.scope = scope
    this.pty = pty
    this.action = action
    this.title = action?.name || 'Shell'
    pty.onData((data) => {
      this.buffer = (this.buffer + data).slice(-maxBuffer)
      for (const send of this.listeners) send({ type: 'data', id: this.id, data })
    })
    pty.onExit((exit) => {
      this.exit = exit
      this.stopping = false
      this.pty = null
      changed()
    })
  }
  summary() {
    return {
      id: this.id,
      title: this.title,
      openedAt: this.openedAt,
      exit: this.exit,
      stopping: this.stopping,
      action: this.action?.launch,
      purpose: this.action?.purpose,
      ...(this.action?.claudeProfile && { claudeProfile: this.action.claudeProfile }),
    }
  }
  stop() {
    if (this.exit || this.stopping) return
    this.stopping = true
    this.pty.kill('SIGHUP')
    setTimeout(() => {
      if (this.pty) this.pty.kill('SIGKILL')
    }, 1800).unref()
  }
}

// Sessions outlive browser tabs. Only the attaching client receives scrollback.
// Commands and output never enter the global snapshot or the agent transcript.
export class Terminals {
  sessions = new Map()
  connections = new Set()
  closed = false
  constructor(projects, launch = launchShell, blocked = () => false) {
    this.projects = projects
    this.launch = launch
    this.blocked = blocked
  }
  busy(cwd) {
    // A checkout can be shared across projects. Stopping PTYs own it until exit.
    for (const session of this.sessions.values()) {
      if (session.scope.cwd === cwd && !session.exit) return true
    }
    return false
  }
  connect(project, worker, notify) {
    const scope = scopeFor(this.projects(), project, worker)
    const sameProject = (s) => s.scope.project === scope.project && s.scope.root === scope.root
    const matches = (s) => sameProject(s) && s.scope.cwd === scope.cwd
    // Keep keystrokes and output bound to the original checkout without
    // running a Git command for every terminal packet.
    const checkBinding = () => {
      const fresh = scopeFor(this.projects(), project, worker)
      if (fresh.root !== scope.root || fresh.cwd !== scope.cwd)
        throw new Error('Checkout changed. Open the terminal again.')
    }
    const send = (message) => {
      try {
        checkBinding()
      } catch (error) {
        detach()
        notify({ type: 'error', message: error.message })
        return
      }
      notify(message)
    }
    const local = () => [...this.sessions.values()].filter(matches)
    const list = () => {
      // Keep tab numbers in sync with each checkout, including its exited tabs.
      // Cross-checkout summaries never contain commands or scrollback.
      const numbers = new Map()
      const running = []
      for (const session of this.sessions.values()) {
        if (!sameProject(session)) continue
        const {
          id,
          openedAt,
          stopping,
          scope: { cwd },
        } = session
        const number = (numbers.get(cwd) || 0) + 1
        numbers.set(cwd, number)
        if (session.exit) continue
        const title = session.action ? session.title : 'Shell ' + number
        running.push({ id, title, cwd, openedAt, stopping })
      }
      send({ type: 'sessions', items: local().map((s) => s.summary()), running })
    }
    const changed = () => {
      for (const peer of this.connections) if (peer.sameProject({ scope })) peer.list()
    }
    let review,
      selected = null,
      disposed = false
    const detach = () => {
      selected?.listeners.delete(send)
      selected = null
    }
    const attach = (s) => {
      detach()
      selected = s
      s.listeners.add(send)
      send({ type: 'attached', id: s.id, buffer: s.buffer, readOnly: !!s.exit || s.stopping })
    }
    const find = (id) => {
      const s = this.sessions.get(id)
      if (!s || !matches(s)) throw new Error('Terminal not found in this checkout.')
      return s
    }
    const validate = () => {
      checkBinding()
      if (scope.root !== scope.cwd && !dispatchBranches(scope.root, scope.root).has(scope.cwd))
        throw new Error('This checkout no longer belongs to the project.')
      return dispatchBranches(scope.root, scope.cwd).get(scope.cwd)
    }
    const checkAvailable = () => {
      if (this.blocked(scope.cwd))
        throw new Error(
          'A task check is running in this checkout. Wait for it to finish before starting a terminal.',
        )
    }
    const refresh = async () => {
      review = undefined
      const branch = validate()
      const identity = checkoutIdentity(scope.cwd)
      const catalog = await actionCatalog(scope.cwd)
      if (disposed) return
      review = {
        branch,
        identity,
        checkout: randomUUID(),
        offered: new Set(catalog.actions.map((a) => a.fingerprint)),
      }
      send({
        type: 'catalog',
        checkout: review.checkout,
        root: scope.root,
        cwd: scope.cwd,
        branch,
        ...catalog,
      })
      list()
    }
    const handle = async (message) => {
      if (!message || disposed || this.closed) return
      checkBinding()
      const { type, id } = message
      switch (type) {
        case 'refresh':
          return refresh()
        case 'startClaude':
        case 'start': {
          const size = dimensions(message)
          let action, interactive
          const branch = validate()
          if (type === 'startClaude' || message.fingerprint !== undefined) {
            checkAvailable()
            const approved = review
            if (type === 'startClaude') {
              if (
                !approved ||
                message.checkout !== approved.checkout ||
                Object.keys(message).some(
                  (key) => !['type', 'name', 'review', 'checkout', 'cols', 'rows'].includes(key),
                )
              )
                throw new Error('Refresh and review the Claude Code checkout again.')
              interactive = await interactiveLaunch(message)
              action = {
                claudeProfile: message.name,
                name: 'Claude · ' + message.name,
                launch: 'Claude Code · ' + message.name,
              }
            } else {
              if (!approved?.offered.has(message.fingerprint))
                throw new Error('This action changed. Refresh and review the new command.')
              const { actions } = await actionCatalog(scope.cwd)
              action = actions.find((a) => a.fingerprint === message.fingerprint)
              if (!action) throw new Error('This action changed. Refresh and review the new command.')
            }
            if (
              approved !== review ||
              branch !== approved.branch ||
              validate() !== branch ||
              checkoutIdentity(scope.cwd) !== approved.identity
            )
              throw new Error('The checkout or branch changed. Refresh and review the action again.')
          }
          if (disposed || this.closed) return
          const sessions = local()
          if (sessions.length >= 12 || this.sessions.size >= 48)
            throw new Error('Close an unused terminal before starting another.')
          // A check can start during the catalog read. Keep this guard and registration synchronous.
          checkAvailable()
          let pty
          try {
            pty = this.launch(scope.cwd, action, size, interactive)
          } catch (error) {
            if (interactive) throw new Error('Could not start Claude Code. Check your local installation.')
            throw error
          }
          const s = new Session(scope, pty, action, changed)
          this.sessions.set(s.id, s)
          attach(s)
          changed()
          return
        }
        case 'attach':
          validate()
          return attach(find(id))
        case 'draftClaude': {
          const projectRow = this.projects().find((row) => row.id === project)
          const issues = projectRow.issues.filter((row) => row.id === message.issue)
          const issue = issues[0]
          const run = projectRow.workers.find((row) => row.id === worker)?.run
          if (
            !selected?.pty ||
            selected.id !== id ||
            selected.stopping ||
            !selected.action?.claudeProfile ||
            selected.action.claudeProfile !== message.profile ||
            issues.length !== 1 ||
            !issue.claudeHandoff ||
            issue.closed ||
            issue.worker !== worker ||
            issue.kind !== 'question' ||
            issue.method !== 'relay' ||
            issue.request == null ||
            !run?.turn ||
            run.task !== issue.task ||
            run.stop ||
            run.finishing ||
            !message.version ||
            message.version !== answerVersion(projectRow, issue) ||
            !validClaudeDraft(message.text)
          )
            throw new Error('Check the waiting handoff, Claude session and single-line brief again.')
          if (
            !review ||
            review.checkout !== message.checkout ||
            validate() !== review.branch ||
            checkoutIdentity(scope.cwd) !== review.identity
          )
            throw new Error('The checkout changed. Review the handoff again.')
          selected.pty.write(message.text)
          return
        }
        case 'input': {
          if (!selected || selected.id !== id || !selected.pty || selected.stopping)
            throw new Error('No live terminal selected.')
          if (typeof message.data !== 'string' || message.data.length > 65536)
            throw new Error('Invalid terminal input.')
          selected.pty.write(message.data)
          return
        }
        case 'resize': {
          if (selected && selected.id === id && selected.pty) {
            const { cols, rows } = dimensions(message)
            selected.pty.resize(cols, rows)
          }
          return
        }
        case 'stop':
          find(id).stop()
          changed()
          return
        case 'stopDetached': {
          const s = this.sessions.get(id)
          if (!s || !sameProject(s) || s.exit) throw new Error('Running terminal not found in this project.')
          if (message.confirmed !== true) throw new Error('Confirm before stopping a detached terminal.')
          const p = this.projects().find((p) => p.id === project)
          if (s.scope.cwd === scope.root || p.workers?.some((w) => !w.archived && w.cwd === s.scope.cwd))
            throw new Error('This checkout is active. Open the terminal there to stop it.')
          s.stop()
          changed()
          return
        }
        case 'remove': {
          const s = find(id)
          if (!s.exit) throw new Error('Stop this terminal before removing it.')
          this.sessions.delete(id)
          for (const notify of s.listeners) notify({ type: 'removed', id })
          s.listeners.clear()
          changed()
          return
        }
        default:
          throw new Error('Unknown terminal request.')
      }
    }
    const client = {
      handle,
      sameProject,
      list,
      close: () => {
        disposed = true
        detach()
        this.connections.delete(client)
      },
    }
    this.connections.add(client)
    return client
  }
  close() {
    this.closed = true
    for (const client of this.connections) client.close()
    for (const session of this.sessions.values()) session.stop()
    this.sessions.clear()
  }
}
