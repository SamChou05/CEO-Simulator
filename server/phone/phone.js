// The bearer token and confirmation ticket live only in this page's memory.
const el = (id) => document.getElementById(id)
let session, ticket, expiry, ticketExpiry, lastProjects
// Only opaque review references survive returning to the list. Never cache reports.
const viewed = new Set()
const reviewButtons = new Map()
let notification
let busy = false
let notify = false
function message(text) {
  el('status').textContent = text
}
function element(tag, text) {
  const node = document.createElement(tag)
  node.textContent = text
  return node
}
function show(panel) {
  for (const name of ['pair', 'overview', 'review']) el(name).hidden = name !== panel
  el('disconnect').hidden = !session
  window.scrollTo(0, 0)
}
function dismissAlert() {
  if (!notification) return
  notification.onclick = null
  notification.close?.()
  notification = undefined
}
function clearInspection() {
  clearTimeout(ticketExpiry)
  ticket = undefined
  el('details').replaceChildren()
  el('consequences').textContent = ''
  el('confirm').hidden = true
  el('next').hidden = true
  el('next').onclick = null
  el('next').textContent = ''
}
function forget() {
  clearTimeout(expiry)
  clearInspection()
  dismissAlert()
  viewed.clear()
  reviewButtons.clear()
  el('results').replaceChildren()
  el('remaining').textContent = ''
  session = lastProjects = undefined
  notify = false
  el('code').value = ''
  el('timing').textContent = ''
  el('projects').replaceChildren()
  show('pair')
  message('Session ended.')
}
async function post(path, data = {}) {
  const active = session
  const headers = { 'content-type': 'application/json' }
  if (session) headers.authorization = 'Bearer ' + session.token
  const response = await fetch(path, {
    method: 'POST',
    headers,
    body: JSON.stringify(data),
    cache: 'no-store',
    credentials: 'omit',
    redirect: 'error',
    signal: AbortSignal.timeout(10000),
  })
  if (!response.ok) {
    if (response.status === 401 && active && active === session) forget()
    throw new Error()
  }
  return response.json()
}
async function run(fn, error) {
  if (busy) return
  busy = true
  const connected = !!session
  const controls = document.querySelectorAll('button')
  controls.forEach((button) => (button.disabled = true))
  try {
    await fn()
  } catch {
    if (!connected && session) message('Paired. Check your tunnel and refresh to see projects.')
    else if (!connected || session) message(error)
  } finally {
    busy = false
    controls.forEach((button) => (button.disabled = false))
  }
}
function alerts() {
  el('alerts').hidden = !('Notification' in window) || Notification.permission === 'denied'
  el('alerts').textContent = notify ? 'Mute alerts' : 'Enable alerts'
}
el('alerts').onclick = async () => {
  if (notify) {
    dismissAlert()
    notify = false
    alerts()
    message('Alerts muted.')
    return
  }
  const active = session
  if (Notification.permission === 'default') {
    try {
      await Notification.requestPermission()
    } catch {}
  }
  if (session !== active) return
  notify = Notification.permission === 'granted'
  alerts()
  message(notify ? 'Alerts enabled while this page is active.' : 'This browser did not enable alerts.')
}
function reviews(projects) {
  return projects.flatMap((p) =>
    p.reviews.map((id, index) => ({
      id,
      project: p.name,
      number: p.reviews.length > 1 ? ' ' + (index + 1) : '',
    })),
  )
}
function renderQueue() {
  const rows = reviews(lastProjects)
  const pending = rows.filter((row) => !viewed.has(row.id))
  const list = el('results')
  const focused = rows.find((row) => reviewButtons.get(row.id) === document.activeElement)
  reviewButtons.clear()
  list.replaceChildren()
  el('queue').hidden = !rows.length
  el('remaining').textContent = pending.length + ' of ' + rows.length + ' unopened this session'
  for (const row of rows) {
    const item = element('div', '')
    const label = row.project + (viewed.has(row.id) ? ' · Viewed' : '')
    const button = element('button', 'Review result' + row.number)
    button.setAttribute('aria-description', label)
    button.onclick = () => inspect(row.id)
    item.append(element('strong', label), button)
    reviewButtons.set(row.id, button)
    list.append(item)
  }
  if (focused) reviewButtons.get(focused.id).focus({ preventScroll: true })
  return pending[0]
}
let refreshId = 0
async function refresh(background = false) {
  const active = session
  const request = ++refreshId
  const { projects } = await post('/status')
  if (request !== refreshId) return
  if (!session || session !== active || (background && (busy || !el('review').hidden))) return
  el('timing').textContent =
    'Updated ' +
    new Date().toLocaleTimeString() +
    ' · Paired until ' +
    new Date(session.expires).toLocaleTimeString()
  if (JSON.stringify(projects) === JSON.stringify(lastProjects)) return
  const attention = (list) => list.reduce((sum, p) => sum + p.attention, 0)
  const previous = new Set(lastProjects?.flatMap((p) => p.reviews))
  const newReview = reviews(projects).find((row) => !previous.has(row.id))
  if (lastProjects && (newReview || attention(projects) > attention(lastProjects))) {
    message('New decisions need your attention.')
    if (notify) {
      try {
        dismissAlert()
        notification = new Notification('Relay', { body: 'Review pending work in Relay.' })
        // A notification can focus a choice, never request a report or replace a ticket.
        notification.onclick = () => {
          if (session !== active) return
          window.focus()
          if (busy || !el('review').hidden) return
          const target = reviewButtons.get(newReview?.id)
          if (target) {
            target.focus()
            target.scrollIntoView({ block: 'center' })
          } else el('refresh').focus()
        }
      } catch {
        notify = false
        alerts()
        message('New decisions need your attention. Browser alerts unavailable.')
      }
    }
  }
  lastProjects = projects
  const ids = new Set(projects.flatMap((p) => p.reviews))
  for (const id of viewed) if (!ids.has(id)) viewed.delete(id)
  renderQueue()
  const list = el('projects')
  list.replaceChildren()
  if (!projects.length) list.append(element('p', 'Open a repository in Relay to see its status here.'))
  for (const project of projects) {
    const card = element('article', '')
    card.append(element('h2', project.name))
    card.append(
      element(
        'p',
        (project.paused ? 'Paused · ' : '') +
          project.active +
          ' active · ' +
          project.attention +
          (project.attention === 1 ? ' pending decision' : ' pending decisions'),
      ),
    )
    if (project.pause) {
      const button = element('button', 'Pause queue')
      button.onclick = () => inspect(project.pause)
      card.append(button)
    }
    list.append(card)
  }
}
function inspect(id) {
  run(async () => {
    // Moving on is never confirmation. Even a failed request must retire the prior ticket.
    clearInspection()
    message('Loading review…')
    let result
    try {
      result = await post('/inspect', { id })
    } catch (error) {
      if (session) show('overview')
      throw error
    }
    if (!session) return
    ticket = result.ticket
    el('confirm').hidden = false
    ticketExpiry = setTimeout(() => {
      ticket = undefined
      el('confirm').hidden = true
      message('Confirmation expired. Go back to projects and inspect the current status again.')
    }, 60000)
    const card = result.card
    const details = el('details')
    details.replaceChildren(element('h2', card.project))
    const pause = card.kind === 'pause'
    if (!pause) {
      viewed.add(id)
      const next = renderQueue()
      if (next) {
        el('next').textContent = 'Next unopened result' + next.number + ' · ' + next.project
        el('next').hidden = false
        el('next').onclick = () => inspect(next.id)
      }
      for (const [heading, body] of [
        ['Task', card.task],
        ['Expected result', card.expected],
        ['Report from ' + card.worker, card.result],
        ['Passing check', card.check + ' · ' + new Date(card.checkedAt).toLocaleString()],
        ['Branch', card.branch],
        ['Commit', card.revision],
      ])
        details.append(element('h3', heading), element(heading === 'Commit' ? 'code' : 'p', body))
    }
    el('consequences').textContent = pause
      ? 'Pausing holds new tasks and messages. Active turns continue. Resume from your computer.'
      : 'Accepting can start dependent work and send configured updates. Publishing and merging stay separate.'
    el('confirm').textContent = pause ? 'Confirm pause' : 'Accept checked result'
    message('Confirm within one minute.')
    show('review')
    details.focus({ preventScroll: true })
  }, 'Review unavailable. Refresh and check the desktop.')
}
el('confirm').onclick = () =>
  run(async () => {
    const pending = ticket
    if (!pending) return
    clearTimeout(ticketExpiry)
    ticket = undefined
    try {
      await post('/confirm', { ticket: pending })
      if (!session) return
      message('Decision recorded in Activity.')
    } finally {
      clearInspection()
      if (session) {
        show('overview')
        await refresh()
      }
    }
  }, 'Decision unconfirmed. Check Activity on your computer before trying again.')
el('back').onclick = () => {
  clearInspection()
  message('')
  show('overview')
  el('refresh').click()
}
el('connect').onclick = () =>
  run(async () => {
    const code = el('code').value.trim()
    el('code').value = ''
    const connected = await post('/pair', { code })
    session = connected
    expiry = setTimeout(forget, 15 * 60 * 1000)
    show('overview')
    message('')
    alerts()
    await refresh()
  }, 'Code unavailable. Check the tunnel and request a new code on your computer.')
el('code').onkeydown = (event) => {
  if (event.key === 'Enter') el('connect').click()
}
el('disconnect').onclick = () =>
  run(async () => {
    try {
      await post('/disconnect')
    } finally {
      forget()
    }
  }, 'Disconnected on this device.')
el('refresh').onclick = () => run(refresh, 'Can’t refresh. Check your tunnel.')
setInterval(async () => {
  if (!session || busy) return
  const active = session
  try {
    await refresh(true)
  } catch {
    if (session === active && !busy) message('Can’t refresh. Last status may be out of date.')
  }
}, 15000)
window.addEventListener('pagehide', forget)
