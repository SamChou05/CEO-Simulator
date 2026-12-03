import assert from 'node:assert/strict'
import test from 'node:test'
import { detailsPage } from './helpers/details-page.mjs'

test('Team keeps reports and requests with the selected assignment while the lead drafts', async (t) => {
  const app = await detailsPage(t)
  if (!app) return
  const { page, errors } = app
  await page.setViewportSize({ width: 320, height: 740 })
  await page.evaluate(() => (document.querySelector('.shade').className = 'shade drawer panel-thread'))
  const workers = ['lead', 'ui', 'qa', 'other'].map((id, skin) => ({
    id,
    name: id === 'lead' ? 'River' : 'Alex',
    lead: id === 'lead',
    skin,
    role: 'Engineer',
    chat: [],
  }))
  const task = (id, worker, title, status, parent) => ({ id, worker, title, status, parent, at: 1, deps: [] })
  const goal = task('first', 'lead', 'Ship checkout', 'waiting')
  const second = task('second', 'lead', 'Ship checkout', 'completed')
  const ui = {
    ...task('layout', 'ui', 'Layout', 'completed', goal.id),
    result: 'Line one\n' + 'x'.repeat(400) + ' approved',
  }
  const qa = task('tests', 'qa', 'Run tests', 'blocked', goal.id)
  goal.deps = [ui.id, qa.id]
  const old = { ...task('old', 'qa', 'Previous release', 'completed', second.id), result: 'Earlier report' }
  const project = {
    id: 'p',
    name: 'Store',
    branch: 'main',
    cwd: '/fixture',
    workers,
    tasks: [second, old, goal, ui, qa, task('another', 'other', 'Unrelated work', 'working', 'unrelated')],
    issues: [{ kind: 'question', id: 'ask', task: qa.id, worker: 'qa', title: 'Which browser?', at: 2 }],
    events: [],
    messages: [],
    notes: [],
  }
  const show = () => page.evaluate((data) => window.show(data), [project, { kind: 'thread', id: 'lead' }])
  const button = (name) => page.getByRole('button', { name, exact: true })
  await show()
  const draft = page.getByRole('textbox', { name: 'Message River', exact: true })
  await draft.fill('Keep this draft')
  await button('Team').click()
  const team = page.getByRole('region', { name: 'Team reports' })
  const select = team.getByRole('combobox', { name: 'Lead assignment' })
  assert.equal(await select.inputValue(), goal.id)
  await button('Open lead assignment').click()
  assert.deepEqual(await page.evaluate(() => window.events.splice(0)), [{ kind: 'task', id: goal.id }])
  assert.equal(await team.locator('.rd-lead-child').count(), 2)
  assert.match(await team.innerText(), /Alex · qa/)
  assert.doesNotMatch(await team.innerText(), /Earlier report|Unrelated work/)
  await button('Needs you · 1').click()
  await team.getByRole('button', { name: /Review question/ }).click()
  assert.deepEqual(await page.evaluate(() => window.events.splice(0)), [{ kind: 'issue', id: 'ask' }])
  await button('Done · 1').click()
  const search = team.getByLabel('Search team reports')
  await search.fill('missing')
  await team.getByText('No matching subtasks.').waitFor()
  await search.fill('APPROVED')
  await team.getByText('Read result').click()
  assert.match(await team.innerText(), /approved/)
  assert.ok(await team.evaluate((el) => el.scrollWidth <= el.clientWidth + 1))
  await select.selectOption('second')
  await team.getByText('Read result').click()
  assert.match(await team.innerText(), /Earlier report/)
  project.tasks.reverse()
  await show()
  assert.equal(await select.inputValue(), 'second')
  project.tasks.push({ ...second })
  await show()
  await team.getByText(/no longer available/).waitFor()
  assert.equal(await team.locator('.rd-lead-child').count(), 0)
  await select.selectOption('first')
  project.tasks.push({ ...qa })
  await show()
  assert.equal(await team.getByRole('button', { name: /Review question/ }).count(), 0)
  await team.getByText('Some task links are unavailable').waitFor()
  await button('Chat').click()
  assert.equal(await draft.inputValue(), 'Keep this draft')
  assert.deepEqual(await page.evaluate(() => window.events), [])
  assert.deepEqual(errors, [])
})
