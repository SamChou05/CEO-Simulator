// Production host and Chromium, SQLite, real Git and a local check. The
// loopback script supplies both CLI replies and commits the fixture repair.
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'
import { fakeGitHub } from './helpers/github-delivery.mjs'
import { activeMarker, providerGroup } from './helpers/context-groups.mjs'
import { button, loopbackHost, poll } from './helpers/loopback-host.mjs'

for (const failCI of [false, true])
  test(
    failCI
      ? 'a failing PR returns to the original builder and the new revision is retested before a separate merge'
      : 'one prompt through independent review, a final check and explicit acceptance',
    { timeout: 60000 },
    async (t) => {
      const goal = 'Fix the checkout total when buying multiple items.'
      const report = 'Checkout now multiplies price by quantity.'
      const command = 'node verify.mjs'
      let revision
      const respond = ({ input }, n) => {
        if (n === 3 && failCI) {
          revision = commit('price * (quantity ?? 1)')
          return 'Handled a missing quantity. Ready for the original local check.'
        }
        const marker = activeMarker(input)
        if (n === 1) {
          assert.equal(marker.step, 'build')
          revision = commit('price * quantity')
          return report
        }
        assert.equal(n, 2)
        assert.equal(marker.step, 'review')
        const user = input.filter((x) => x.role === 'user').flatMap((x) => x.content.map((c) => c.text))
        const reports = JSON.parse(providerGroup(user, 'relayResults', marker.groups.relayResults))
        assert.deepEqual(
          reports.map((r) => r.text),
          [report],
        )
        return 'Reviewed the change. Run verify.mjs before accepting.'
      }
      const { relay, current, page, click, dialog, requests, actions, errors } = await loopbackHost(
        t,
        'first-review',
        respond,
      )
      const { cwd } = await current()
      const git = (...args) =>
        execFileSync('git', ['-c', 'user.name=Fixture', '-c', 'user.email=test@example.org', ...args], {
          cwd,
          env: relay.env,
          encoding: 'utf8',
        }).trim()
      function commit(expression) {
        writeFileSync(
          join(cwd, 'checkout.mjs'),
          'export const total = (price, quantity) => ' + expression + '\n',
        )
        git('add', 'checkout.mjs', 'verify.mjs', 'relay.json')
        git('commit', '-qm', 'Checkout total ' + expression)
        return git('rev-parse', 'HEAD')
      }
      writeFileSync(join(cwd, 'relay.json'), JSON.stringify({ version: 1, actions: { verify: command } }))
      writeFileSync(
        join(cwd, 'verify.mjs'),
        "import { total } from './checkout.mjs'\nif (total(7, 3) !== 21) process.exit(1)\n",
      )
      const original = commit('price')
      assert.equal(spawnSync('node', ['verify.mjs'], { cwd, env: relay.env }).status, 1)
      await page.getByRole('textbox', { name: 'First assignment' }).fill(goal)
      await page.getByRole('combobox', { name: 'Assignment mode' }).selectOption('pair')
      await button(page, 'Start pair').click()
      await click('Close')
      const pending = await poll(async () => {
        const p = await current()
        return p.issues.find((i) => i.kind === 'review' && !i.closed)
      }, 'Scout’s review')
      assert.notEqual(revision, original)
      await page
        .locator('nav')
        .getByRole('button', { name: /^(Repository inbox|Inbox)/ })
        .click()
      await page.locator('.decision-row').filter({ hasText: pending.title }).click()
      await click('Verify final revision')
      await dialog
        .getByRole('combobox', { name: 'Check to run' })
        .selectOption({ label: 'verify · relay.json' })
      await dialog.getByText(command, { exact: true }).waitFor()
      await dialog.locator('.tc-scope').getByText(revision, { exact: true }).waitFor()
      assert.equal(
        actions.some((a) => a.type === 'runCheck'),
        false,
      )
      // Drop successful responses only after SQLite has committed the actions.
      // The second walkthrough exercises the ordinary response path.
      const confirmations = []
      if (!failCI) {
        await page.route('**/api/action', async (route) => {
          const body = route.request().postDataJSON()
          if (body.type === 'runCheck' || body.type === 'resolve') {
            const response = await route.fetch()
            if (!response.ok()) return route.fulfill({ response })
            return route.abort()
          }
          if (body.type === 'readReviewReceipt') {
            const response = await route.fetch()
            confirmations.push((await response.json()).result)
            return route.fulfill({ response })
          }
          return route.continue()
        })
      }
      await click('Run check')
      await dialog.getByText(/Passed\. Relay will check the revision/).waitFor()
      const checked = (await current()).issues.find((i) => i.id === pending.id)
      assert.ok(!checked.closed && !checked.acceptance)
      assert.equal(checked.checkRuns.length, 1)
      const [run] = checked.checkRuns
      assert.deepEqual(
        [run.status, run.code, run.revision, run.finalReview],
        ['passed', 0, revision, pending.id],
      )
      await click('Accept result')
      await poll(
        async () => (await current()).issues.find((i) => i.id === pending.id)?.acceptance,
        'acceptance',
      )
      if (!failCI) {
        await poll(() => confirmations.length === 2, 'check and acceptance receipts')
        await dialog.waitFor({ state: 'hidden' })
        assert.deepEqual(confirmations, [
          { key: actions.find((a) => a.type === 'runCheck').key, result: run.id },
          { key: actions.find((a) => a.type === 'resolve').key, result: null },
        ])
        assert.equal(await page.locator('.toast').count(), 0)
      }
      const remote = fakeGitHub(relay, original, revision)
      git('remote', 'add', 'origin', 'https://github.com/example/checkout.git')
      await relay.restart(page)
      const saved = await current()
      const [build, review] = saved.tasks.map((task) => task.attempts[0])
      assert.deepEqual([build.before.revision, build.after.revision], [original, revision])
      assert.equal(run.finalAttempt, review.id)
      const receipt = saved.issues.find((i) => i.id === pending.id).acceptance
      assert.deepEqual(
        [receipt.finalCheck, receipt.attempt, receipt.revision],
        [run.id, run.finalAttempt, revision],
      )
      assert.deepEqual(
        saved.tasks.map((task) => task.status),
        ['completed', 'completed'],
      )
      assert.deepEqual(
        actions.filter((a) => ['startFirstTask', 'runCheck', 'resolve'].includes(a.type)).map((a) => a.type),
        ['startFirstTask', 'runCheck', 'resolve'],
      )
      // Deliver only through the fake gh executable. Neither preview nor
      // publication can merge, even when every simulated check is green.
      await page.locator('nav').getByRole('button', { name: 'Overview', exact: true }).click()
      const summary = page.getByRole('region', { name: 'Workspace at a glance' })
      await summary.getByRole('button', { name: /Tested results 1/ }).click()
      await summary.locator('.ov-skim-detail button').click()
      await click('Preview pull request')
      await dialog.getByText('Review diff', { exact: true }).click()
      assert.match(await dialog.locator('.pr-delivery pre').innerText(), /price \* quantity/)
      assert.deepEqual(remote().calls, ['graphql'])
      await click('Publish pull request')
      await dialog.getByText('Published on GitHub', { exact: true }).waitFor()
      assert.ok(remote().published && !remote().merged)
      let deliveredIssue = pending.id
      if (failCI) {
        const failed = revision
        remote.advance({ failure: true })
        await click('Refresh delivery')
        await dialog.getByText('Authorize one CI repair', { exact: true }).click()
        assert.equal(requests.length, 2)
        await click('Repair once and retest')
        const result = await poll(async () => {
          const latest = await current()
          const ci = latest.issues.find((i) => i.id === pending.id)?.ci
          if (ci?.state === 'held') assert.fail('Follow-up was held ' + JSON.stringify(latest.tasks.at(-1)))
          const next = latest.issues.find((i) => i.task === ci?.task && i.kind === 'review' && !i.closed)
          return next?.checkRuns?.[0]?.status === 'passed' && next
        }, 'a fresh check after the simulated CI failure')
        const repaired = await current()
        const repair = repaired.tasks.find((t) => t.id === result.task)
        assert.equal(repair.worker, saved.tasks[0].worker)
        assert.equal(repair.attempts.length, 1)
        assert.equal(repair.attempts[0].before.revision, failed)
        assert.equal(repair.attempts[0].after.revision, revision)
        assert.notEqual(revision, failed)
        assert.equal(result.checkRuns.length, 1)
        assert.equal(result.checkRuns[0].revision, revision)
        assert.equal(result.checkRuns[0].fingerprint, run.fingerprint)
        assert.equal(remote().head, failed)
        assert.ok(!remote().merged)
        await click('Close')
        await page
          .locator('nav')
          .getByRole('button', { name: /^(Repository inbox|Inbox)/ })
          .click()
        await page.locator('.decision-row').filter({ hasText: result.title }).click()
        await click('Accept result')
        deliveredIssue = result.id
        await poll(
          async () => (await current()).issues.find((i) => i.id === result.id)?.acceptance,
          'new acceptance',
        )
        // Simulate the developer pushing the new revision and CI succeeding.
        remote.advance({ head: revision, failure: false })
        await relay.restart(page)
        await page.locator('nav').getByRole('button', { name: 'Overview', exact: true }).click()
        await summary.getByRole('button', { name: /Tested results 2/ }).click()
        await summary.locator('.ov-skim-detail button').first().click()
        await click('Preview pull request')
      } else await click('Refresh delivery')
      await click('Merge pull request #34')
      await dialog.getByText('Merged on GitHub', { exact: true }).waitFor()
      assert.deepEqual(remote().calls, [
        'graphql',
        'graphql',
        'repos/example/checkout/pulls',
        ...(failCI ? Array(4).fill('graphql') : []),
        'graphql',
        'graphql',
        'repos/example/checkout/pulls/34/merge',
        'graphql',
      ])
      await relay.restart(page)
      const delivered = (await current()).issues.find((i) => i.id === deliveredIssue)
      assert.equal(delivered.delivery?.state, 'merged')
      assert.equal(delivered.delivery?.revision, revision)
      assert.equal(delivered.delivery?.mergeCommit, 'f'.repeat(40))
      assert.equal(requests.length, failCI ? 3 : 2)
      assert.deepEqual(errors, [])
    },
  )
