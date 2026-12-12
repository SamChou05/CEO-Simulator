// Orbit uses in-memory examples even if a checkout is supplied to the action.
export const examples = new Map([
  [
    'README.md',
    `# Orbit

Sign in with a link sent to your email.

## Session flow

1. Request a sign-in link in the **SignInForm** component.
2. Follow the link to start a session.
3. Sign out to revoke the active session.

The session tests live in \`tests/session.test.ts\`.
`,
  ],
  [
    'db/schema.ts',
    `import { table, text, uuid } from "./database"

export const users = table("users", {
  id: uuid().primaryKey(),
  email: text().unique(),
  displayName: text(),
})
`,
  ],
  [
    'src/components/SignInForm.tsx',
    `import { useState, type FormEvent } from "react"
import { sendLink } from "../auth"

export function SignInForm() {
  const [pending, setPending] = useState(false)

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const form = new FormData(event.currentTarget)
    setPending(true)
    try {
      await sendLink(String(form.get("email")))
    } finally {
      setPending(false)
    }
  }

  return (
    <form onSubmit={submit}>
      <label htmlFor="email">Email address</label>
      <input id="email" name="email" type="email" autoComplete="email" required />
      <button disabled={pending}>
        {pending ? "Sending…" : "Send sign-in link"}
      </button>
    </form>
  )
}
`,
  ],
  [
    'src/session.ts',
    `import { sessions } from "../db"

export async function createSession() {
  return sessions.create({ createdAt: new Date() })
}

export async function revoke(id: string) {
  return sessions.delete(id)
}
`,
  ],
  [
    'src/types/user.ts',
    `export type UserProfile = {
  id: string
  email: string
  displayName: string | null
}
`,
  ],
  [
    'tests/session.test.ts',
    `import { createSession, revoke } from "../src/session"

test("sign-out revokes the active session", async () => {
  const session = await createSession()
  expect(await revoke(session.id)).toBe(true)
})
`,
  ],
])
