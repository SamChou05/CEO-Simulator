import { useLayoutEffect, useState } from 'react'
import Recall from './Recall'
import type { Item } from './model'

export type MessageMemory = { space: string; items: Pick<Item, 'id' | 'revision' | 'text'>[] }

// Consent applies only to this message and account. Never serialize it into
// draft recovery or reuse it for later turns, including a cancelled retry.
export function useMessageMemory(space: string, thread: string, query: string, account?: string) {
  const [selected, choose] = useState<Item[]>([])
  useLayoutEffect(() => {
    choose((previous) => (previous.length ? [] : previous))
  }, [space, thread, query, account])
  return {
    picker: (
      <Recall
        key={JSON.stringify([space, thread, account])}
        space={space}
        selected={selected}
        onChange={choose}
        query={query.trim()}
      />
    ),
    take(): MessageMemory | undefined {
      if (!selected.length) return
      choose([])
      return { space, items: selected.map(({ id, revision, text }) => ({ id, revision, text })) }
    },
  }
}
