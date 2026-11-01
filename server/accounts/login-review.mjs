import { randomUUID } from 'node:crypto'
import { check } from '../validation.mjs'

const fields = new Set(['type', 'key', 'project', 'accountId', 'expectedLoginReview'])
const stale = 'This login review is no longer current. Refresh and check the selected account.'
const storage = 'Could not save the Codex login hold. Check storage and reconnect before restarting Relay.'

// One Coordinator owns the Store and its CLI clients. Persist the Default
// folder identifier separately from sign-in holds. Returning to the original
// folder must not clear a prior sign-in hold or require a new one.
export class LoginReviews {
  #profiles = new Map()
  constructor(store, client) {
    client.watchLogins?.((id, connect, identifyHome) => {
      let bound = identifyHome && store.defaultHome()
      const home = identifyHome?.()
      if (bound === undefined && home) {
        store.bindDefaultHome(home)
        bound = home
      }
      const defaultHomeChanged = bound !== undefined && home !== bound
      const held = store.hasLoginHold(id) || defaultHomeChanged
      const profile = {
        connect,
        held,
        defaultHomeChanged,
        missingHome: defaultHomeChanged && !home,
        token: held ? randomUUID() : undefined,
        invalidateConfirmation() {
          this.token = randomUUID()
        },
        save(value) {
          try {
            // A fresh single-client install may only have a directory
            // after the first handshake. Record it before advertising ready.
            if (!value && identifyHome && bound === undefined) {
              const created = identifyHome()
              if (created) {
                store.bindDefaultHome(created)
                bound = created
              }
            }
            if (value === this.held && !this.error) return
            if (!value && this.defaultHomeChanged) {
              if (!home || identifyHome() !== home) throw new Error('Check the Default Codex home.')
              store.bindDefaultHome(home, bound)
              bound = home
              this.defaultHomeChanged = false
            } else store.setLoginHold(id, value)
          } catch {
            this.held = true
            this.error = value
              ? storage
              : 'Could not clear the Codex login hold. Check storage and try again.'
            throw new Error(this.error)
          }
          this.held = value
          this.error = undefined
          if (!value) this.token = undefined
        },
      }
      this.#profiles.set(id, profile)
      return profile
    })
  }

  snapshot({ accounts }) {
    const result = {}
    for (const [id, profile] of this.#profiles) {
      if (profile.error) result.loginReviewError ??= profile.error
      if (!profile.token) continue
      if (!accounts) {
        result.loginReview = profile.token
        if (profile.defaultHomeChanged) result.defaultHomeChanged = true
      } else {
        result.accounts ??= accounts.map((account) => ({ ...account }))
        const account = result.accounts.find((row) => row.id === id)
        if (account) {
          account.loginReview = profile.token
          if (profile.defaultHomeChanged) account.defaultHomeChanged = true
        }
      }
    }
    return result
  }

  async confirm(action, key) {
    const { accountId, expectedLoginReview } = action
    check(
      Object.keys(action).every((field) => fields.has(field)) &&
        (action.project === undefined || typeof action.project === 'string') &&
        key === action.key &&
        typeof expectedLoginReview === 'string',
      stale,
    )
    const p = this.#profiles.get(accountId)
    check(p, stale)
    for (const other of this.#profiles.values()) {
      if (other.request?.key !== key) continue
      check(other === p && other.request.token === expectedLoginReview && (p.token || !p.held), stale)
      return p.request.pending
    }
    check(p.token === expectedLoginReview && !p.request, stale)
    check(!p.missingHome, 'Restore the original Default Codex home and restart Relay.')
    // At most one restart review per profile per process. Coalesce exact
    // retries, including a lost HTTP response, without a durable receipt.
    const pending = p.connect().catch(() => {
      p.request = undefined
      if (p.token && p.token !== expectedLoginReview)
        throw new Error('The Codex sign-in changed during confirmation. Check the account and review again.')
      throw new Error(
        p.error || 'Could not verify a ChatGPT login. Check the original account in Codex and try again.',
      )
    })
    p.request = { key, token: p.token, pending }
    return pending
  }
}
