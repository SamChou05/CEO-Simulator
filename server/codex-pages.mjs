// Only publish a complete sequence. A repeated cursor would otherwise keep
// importing the same page while the user waits for the picker or Sync.
export async function* codexPages(read) {
  const seen = new Set()
  let cursor
  do {
    const page = await read(cursor)
    if (!Array.isArray(page?.data))
      throw new Error('Codex returned an incomplete list. Refresh and try again.')
    cursor = page.nextCursor
    if (cursor) {
      if (typeof cursor !== 'string' || seen.has(cursor))
        throw new Error('Codex returned an invalid page cursor. Refresh and try again.')
      seen.add(cursor)
    }
    yield page.data
  } while (cursor)
}
