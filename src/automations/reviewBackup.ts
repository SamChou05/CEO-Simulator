// A review has one backup per window. Reopening it shares the approval ID,
// but must never move a live editor's only durable copy out from under it.
export function holdReview(key: string) {
  if (!navigator.locks) return
  let release!: () => void
  const lifetime = new Promise<void>((resolve) => {
    release = resolve
  })
  void navigator.locks.request(key, { mode: 'shared' }, () => lifetime).catch(() => {})
  return release
}

export async function retireReview({ key, raw }: { key: string; raw: string }) {
  function remove() {
    if (localStorage.getItem(key) !== raw) return 'changed' as const
    localStorage.removeItem(key)
    return 'removed' as const
  }
  if (!navigator.locks) return remove()
  return navigator.locks.request(key, { ifAvailable: true }, (lock) => (lock ? remove() : ('open' as const)))
}
