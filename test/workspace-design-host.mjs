import test from 'node:test'
import assert from 'node:assert/strict'
import { loopbackHost, button } from './helpers/loopback-host.mjs'

const design = {
  name: 'Night shift',
  summary: 'A deep blue office with a live status strip and a shortcut to Tasks.',
  rules: [
    { target: 'office', css: 'background:radial-gradient(ellipse at 80% 100%, #25646f, #172641 75%)' },
    { target: 'header', css: 'background:#f1f5fa;border-bottom:1px solid #ccd8df' },
    { target: 'send', css: 'background:#127c78;color:#fff' },
  ],
  panels: [
    {
      location: 'workspace',
      css: 'background:#101c31;color:white;padding:12px 20px;gap:20px',
      items: [
        { kind: 'heading', label: 'NIGHT SHIFT', css: 'color:#70e8da;letter-spacing:2px;font-size:11px' },
        { kind: 'running', label: 'Running', css: '' },
        { kind: 'queued', label: 'Queued', css: '' },
        { kind: 'tasks', label: 'Open tasks', css: 'background:#255360;color:white;border-radius:16px' },
      ],
    },
  ],
}
const revision = { ...design, name: 'Morning', rules: [{ target: 'office', css: 'background:#eef5ff' }] }

test(
  'Quick search to the installed Codex CLI with scripted design, refinement, discard, rejection and reset',
  { timeout: 60000 },
  async (t) => {
    const { page, requests, errors, actions, current } = await loopbackHost(t, 'design-host', (_, n) =>
      JSON.stringify(
        n === 1
          ? design
          : n === 2
            ? revision
            : { ...design, rules: [{ target: 'header', css: 'background:url(https://example.org)' }] },
      ),
    )
    const click = (name) => button(page, name).click()
    const assignment = page.getByRole('textbox', { name: 'First assignment', exact: true })
    await assignment.fill('Private unsent task')
    const prior = actions.length
    const request = 'Give me a blue night office and a task status strip'
    await page.keyboard.press('ControlOrMeta+k')
    const search = page.getByRole('combobox', { name: 'Search workspace' })
    await search.fill('/ui ' + request)
    await search.press('Enter')
    const input = page.getByRole('textbox', { name: 'Describe your workspace' })
    await input.waitFor()
    assert.equal(requests.length, 0)
    await click('Generate with Codex')
    await button(page, 'View workspace').waitFor({ timeout: 15000 })
    const payload = (i) => JSON.parse(requests[i].input.findLast((x) => x.role === 'user').content[0].text)
    assert.deepEqual(payload(0), { request, previous: null })
    assert.equal(requests[0].text.format.type, 'json_schema')
    assert.doesNotMatch(JSON.stringify(requests[0]), /Private unsent task/)
    assert.ok(!requests[0].tools.some((tool) => /shell|exec_command|^relay_/.test(tool.name)))
    const saved = () => page.evaluate(() => JSON.parse(localStorage.getItem('relay:interface:v1')))
    assert.equal(await saved(), null)
    await click('View workspace')
    await button(page, 'Open tasks').waitFor()
    assert.match(
      await page
        .locator('.office .pan > div')
        .first()
        .evaluate((el) => getComputedStyle(el).backgroundImage),
      /radial-gradient/,
    )
    await click('Keep design')
    assert.equal(await assignment.inputValue(), 'Private unsent task')
    assert.deepEqual((await saved()).current, design)
    await page.reload()
    await button(page, 'Open tasks').waitFor()
    await page.keyboard.press('ControlOrMeta+,')
    await click('Workspace')
    await input.fill('Make the office pale blue')
    await input.press('ControlOrMeta+Enter')
    await page.getByText('Morning', { exact: true }).waitFor()
    assert.deepEqual(payload(1), { request: 'Make the office pale blue', previous: design })
    await click('View workspace')
    await click('Refine')
    await click('Discard')
    assert.deepEqual((await saved()).current, design)
    await input.fill('One more change')
    await click('Refine with Codex')
    await page
      .locator('.workspace-prompt')
      .getByText(/unsupported design/)
      .waitFor()
    assert.equal(await input.inputValue(), 'One more change')
    assert.deepEqual((await saved()).current, design)
    await click('Reset design')
    assert.equal((await saved()).current, null)
    await click('Undo design')
    assert.deepEqual((await saved()).current, design)
    assert.equal(actions.length, prior)
    assert.deepEqual((await current()).workers, [])
    assert.deepEqual(errors, [])
  },
)
