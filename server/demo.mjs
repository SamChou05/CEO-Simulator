import { makeProject, id } from './store.mjs'
export function demo() {
  const p = makeProject('Orbit', null, 'main')
  p.id = 'demo'
  p.demo = true
  const ago = (m) => Date.now() - m * 60000
  p.brief = {
    goals:
      'Ship passwordless sign-in for Orbit. Existing users should be able to sign in and stay signed in across visits.',
    constraints:
      'Keep existing email links valid. Ask before changing session lifetime or adding a third-party service.',
    conventions: 'Use the shared design system and add integration coverage for every auth endpoint.',
  }
  const spec = [
    [
      'Atlas',
      'Team lead',
      'Coordinate auth rollout',
      'working',
      'Integrate the auth changes and report launch readiness.',
    ],
    [
      'Nova',
      'Frontend',
      'Build sign-in flow',
      'working',
      'A responsive sign-in screen with error and loading states.',
    ],
    [
      'Bolt',
      'Backend',
      'Implement session API',
      'blocked',
      'Create and revoke sessions. Include expiry tests.',
    ],
    ['Fern', 'Database', 'Migrate user schema', 'working', 'Reversible migration and updated user types.'],
    ['Pip', 'QA', 'Test auth flows', 'waiting', 'End-to-end tests for sign-in, expiry and sign-out.'],
  ]
  spec.forEach(([name, role, title, status, expected], i) => {
    const w = { id: name, name, role, skin: i, lead: i === 0, chat: [] }
    const t = {
      id: id(),
      worker: name,
      title,
      expected,
      context: p.brief.goals,
      status,
      at: ago(22 - i),
      deps: [],
    }
    w.chat.push({ id: id(), role: 'user', text: title + '. ' + expected, at: t.at })
    if (i > 0) t.parent = p.tasks[0].id
    if (i === 4) t.deps = [p.tasks[2].id]
    p.tasks.push(t)
    p.workers.push(w)
  })
  const msg = (from, to, kind, text, state, m, files = '', remaining = '') => {
    const v = { id: id(), from, to, kind, text, state, files, remaining, at: ago(m) }
    p.messages.unshift(v)
    return v.id
  }
  const m1 = msg(
    'Atlas',
    'Nova',
    'message',
    'Use the existing form components. Keep the sign-in screen keyboard accessible.',
    'acted',
    16,
  )
  const m2 = msg(
    'Atlas',
    'Bolt',
    'message',
    'Please confirm the session timeout with me before setting the default.',
    'received',
    12,
  )
  const m3 = msg(
    'Fern',
    'Atlas',
    'handoff',
    'The user model is ready. The migration can run independently.',
    'acted',
    7,
    'db/schema.ts',
    'Check the session relation during integration.',
  )
  const m4 = msg(
    'Atlas',
    'Pip',
    'message',
    'Prepare expiry and sign-out cases while the API is in review.',
    'received',
    4,
  )
  const m5 = msg(
    'Fern',
    'Nova',
    'handoff',
    'Use UserProfile for the signed-in view. The types now include displayName.',
    'received',
    2,
    'src/types/user.ts',
    'Wire the new type into the sign-in form.',
  )
  const issue = {
    id: id(),
    worker: 'Bolt',
    task: p.tasks[2].id,
    kind: 'question',
    title: 'How long should sessions last?',
    reason: 'The session API needs an expiry time before Pip can test sign-in and sign-out.',
    recommendation:
      'Use 7 days with a refresh on sign-in. This keeps returning users signed in and limits the lifetime of unused sessions.',
    at: ago(1),
  }
  p.issues.push(issue)
  const entry = (i, text, m) => {
    const item = { id: id(), role: 'agent', completedReply: true, text, at: ago(m) }
    p.workers[i].chat.push(item)
    return item.id
  }
  entry(
    0,
    'Nova owns the sign-in experience, Bolt owns sessions, and Fern owns the migration. Pip will test the flow once the API is ready.',
    17,
  )
  entry(
    1,
    'The empty and loading states are wired up. I’m connecting the signed-in view to the new user type.',
    3,
  )
  entry(2, 'I’ve implemented session creation and revocation. ' + issue.title + ' ' + issue.recommendation, 1)
  const source = entry(
    3,
    'The user model now includes displayName. The migration is additive and keeps existing logins valid.',
    7,
  )
  entry(4, 'I’m waiting for Bolt’s session API before running the end-to-end tests.', 5)
  p.notes = [
    {
      id: id(),
      worker: 'Fern',
      source,
      text: 'UserProfile now includes displayName. Existing logins remain valid.',
      at: ago(7),
    },
  ]
  const event = (worker, kind, text, m, ref, detail) =>
    p.events.push({ id: id(), worker, kind, text, at: ago(m), ref, detail })
  event('Bolt', 'issue', 'Asked about session duration', 1, issue.id)
  event('Fern', 'handoff', 'Handed off user types to Nova', 2, m5, 'src/types/user.ts')
  event('Nova', 'file', 'Updated sign-in form', 3, null, 'SignInForm.tsx')
  event('Atlas', 'message', 'Sent a message to Pip', 4, m4)
  event('Pip', 'waiting', 'Waiting on Bolt’s session API', 5, p.tasks[4].id)
  event('Fern', 'handoff', 'Shared schema with Atlas', 7, m3, 'db/schema.ts')
  event('Bolt', 'command', 'Ran session tests', 9, null, 'npm run test:auth')
  event('Atlas', 'message', 'Sent a message to Bolt', 12, m2)
  event('Nova', 'task', 'Started sign-in flow', 14, p.tasks[1].id)
  event('Atlas', 'message', 'Shared UI requirements with Nova', 16, m1)
  return p
}

// The example project never touches a local repository.
const exampleChanges = [
  {
    path: 'src/components/SignInForm.tsx',
    status: 'modified',
    staged: false,
    unstaged: true,
    body: [
      '@@ -18,5 +18,9 @@ export function SignInForm() {',
      '   return (',
      '     <form onSubmit={submit}>',
      '-      <input type="email" />',
      '+      <label htmlFor="email">Email address</label>',
      '+      <input id="email" type="email" autoComplete="email" required />',
      '+      <button disabled={pending}>',
      '+        {pending ? "Sending…" : "Send sign-in link"}',
      '+      </button>',
      '     </form>',
      '   )',
    ],
  },
  {
    path: 'db/schema.ts',
    status: 'modified',
    staged: true,
    unstaged: false,
    body: [
      '@@ -6,3 +6,4 @@ export const users = table("users", {',
      '   id: uuid().primaryKey(),',
      '   email: text().unique(),',
      '+  displayName: text(),',
      ' })',
    ],
  },
  {
    path: 'src/types/user.ts',
    status: 'added',
    staged: true,
    unstaged: false,
    body: [
      '@@ -0,0 +1,5 @@',
      '+export type UserProfile = {',
      '+  id: string',
      '+  email: string',
      '+  displayName: string | null',
      '+}',
    ],
  },
  {
    path: 'tests/session.test.ts',
    status: 'untracked',
    staged: false,
    unstaged: true,
    body: [
      '@@ -0,0 +1,6 @@',
      '+import { createSession, revoke } from "../src/session"',
      '+',
      '+test("sign-out revokes the active session", async () => {',
      '+  const session = await createSession()',
      '+  expect(await revoke(session.id)).toBe(true)',
      '+})',
    ],
  },
]
export function demoChanges() {
  const files = exampleChanges.map(({ body, ...file }) => ({
    ...file,
    additions: body.filter((l) => l.startsWith('+')).length,
    deletions: body.filter((l) => l.startsWith('-')).length,
  }))
  return { cwd: 'Orbit (demo)', branch: 'main', files }
}
export function demoDiff(path) {
  const entry = exampleChanges.find((f) => f.path === path)
  if (!entry) throw new Error('Choose an example file from the changes list.')
  return {
    diff: [
      'diff --git a/' + path + ' b/' + path,
      entry.status === 'modified' ? '--- a/' + path : '--- /dev/null',
      '+++ b/' + path,
      ...entry.body,
      '',
    ].join('\n'),
  }
}
