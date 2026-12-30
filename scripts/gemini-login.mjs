import { codexOnboarding } from '../server/accounts/onboarding.mjs'
import { googleLogin, geminiSession } from '../server/providers/antigravity/profiles.mjs'
import { geminiOnboarding } from '../server/providers/antigravity/onboarding.mjs'
import { configuredAntigravity } from '../server/providers/antigravity/review.mjs'

process.umask(0o077)
const accountId = process.argv[2] ?? 'personal'
const { accounts } = codexOnboarding()
const reviewer = configuredAntigravity(process.env.RELAY_ANTIGRAVITY, accounts)
if (reviewer) accounts.push({ name: reviewer.accountId, home: reviewer.home })
const add = geminiOnboarding(accounts, process.env, (process.env.PATH ?? '').split(':'))
if (!add) throw new Error('Use Settings to sign in to existing Google profiles on custom hosts.')
const profile = add(accountId)
console.log('Complete Google sign-in in your browser. Keep codes and credentials there.')
await googleLogin(profile)
const models = await geminiSession(profile, [], (client) => client.models())
console.log(
  'Google · ' +
    accountId +
    ' · ' +
    models.map((m) => m.name).join(', ') +
    '. Restart Relay to load the profile.',
)
