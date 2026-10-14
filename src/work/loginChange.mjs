// A changed login is a hold even when the CLI still reports a signed-in session.
export const loginChange = {
  label: 'Sign-in changed',
  help: 'Restore the original sign-in. Use Settings → Connection to reconnect or review it.',
  queue: 'Assignments are on hold for this account.',
}

/** @param {import('../types').Account} [account] */
export function accountProblem(account) {
  if (!account) return 'Unavailable'
  if (account.accountChanged) return loginChange.label
  if (!account.online) return 'Offline'
  if (!account.signedIn) return 'Signed out'
}

/** @param {import('../types').Snapshot} [snapshot] */
export function defaultLoginChanged(snapshot) {
  return snapshot?.accounts?.length
    ? snapshot.accounts.some((a) => a.id === 'default' && a.accountChanged === true)
    : snapshot?.accountChanged === true
}
