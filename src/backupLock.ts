// Ask for a shared lock before publishing a draft. Another window can
// retire an unchanged backup only after the editor has let it go.
export function holdBackup(key: string) {
  if (!navigator.locks) return
  let release!: () => void
  const lifetime = new Promise<void>((resolve) => {
    release = resolve
  })
  void navigator.locks.request(key, { mode: 'shared' }, () => lifetime).catch(() => {})
  return release
}

export async function retireBackup({ key, raw }: { key: string; raw: string }) {
  function remove() {
    if (localStorage.getItem(key) !== raw) return 'changed' as const
    localStorage.removeItem(key)
    return 'removed' as const
  }
  if (!navigator.locks) return remove()
  return navigator.locks.request(key, { ifAvailable: true }, (lock) => (lock ? remove() : ('open' as const)))
}
