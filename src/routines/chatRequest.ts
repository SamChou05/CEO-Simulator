import type { Chat, Exchange } from './chatStore'

const sourceLimit = 100_000
const historyLimit = 6
const byteLimit = 448 * 1024

export function validChatSource(text: string): boolean {
  return (
    typeof text === 'string' &&
    text.length <= sourceLimit &&
    !!text.trim() &&
    !/[\x00-\x08\x0b\x0c\x0e-\x1f\ud800-\udfff]/u.test(text)
  )
}

export function chatRequest(chat: Chat, account?: string) {
  const attachment = chat.source
  const source = attachment?.text
  if (attachment !== undefined && (typeof source !== 'string' || !validChatSource(source)))
    throw new Error(
      'Attach nonblank draft text up to 100,000 characters without unsupported control characters.',
    )
  const body = {
    mode: 'chat' as const,
    prompt: chat.draft,
    history: [] as Pick<Exchange, 'prompt' | 'reply'>[],
    account,
    ...(source !== undefined && { source }),
  }
  const encoder = new TextEncoder()
  const bytes = (value: unknown) => encoder.encode(JSON.stringify(value)).byteLength
  let size = bytes(body)
  if (size > byteLimit)
    throw new Error('This chat request is too large. Shorten the message or choose a smaller attachment.')
  const oldest = Math.max(0, chat.turns.length - historyLimit)
  for (let i = chat.turns.length - 1; i >= oldest; i--) {
    const { prompt, reply } = chat.turns[i]
    const { text, kind, name, fields, instructions } = reply
    // The saved exchange can include a local attachment receipt. Only send
    // the actual message and reply, and leave the current attachment intact.
    const turn = { prompt, reply: { text, kind, name, fields: [...fields], instructions } }
    // The empty array's brackets are already counted. Each exchange after
    // the first adds one comma, regardless of where it goes in the array.
    const cost = bytes(turn) + (body.history.length ? 1 : 0)
    if (size + cost > byteLimit) break
    size += cost
    body.history.unshift(turn)
  }
  return body
}
