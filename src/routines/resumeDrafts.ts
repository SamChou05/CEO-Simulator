import type { Chat } from './chatStore'

export type ResumableDraft = {
  id: string
  chatId: string
  target: number | 'file' | 'message'
  title: string
  text: string
  updated: number
  attached: boolean
}

const titleLimit = 100

function draftTitle(value: string, fallback: string) {
  const title = value.trim().replace(/\s+/g, ' ')
  if (title.length <= titleLimit) return title || fallback
  return (
    title
      .slice(0, titleLimit - 1)
      .replace(/[\ud800-\udbff]$/, '')
      .trimEnd() + '…'
  )
}

const tieOrder = (target: ResumableDraft['target']) => (target === 'message' ? 0 : target === 'file' ? 2 : 1)

export function resumeDrafts(chats: Chat[]): ResumableDraft[] {
  const drafts: ResumableDraft[] = []
  for (const chat of chats) {
    function add(
      target: ResumableDraft['target'],
      title: string,
      text: string,
      updated?: number,
      attached = false,
    ) {
      drafts.push({
        id: `${chat.id}:${target}`,
        chatId: chat.id,
        target,
        title,
        text,
        updated: updated ?? chat.updated,
        attached,
      })
    }

    const attached = !!chat.source
    if (chat.draft.trim() || attached)
      add(
        'message',
        draftTitle(chat.file?.name ?? chat.turns[0]?.prompt ?? chat.draft, 'Untitled chat'),
        chat.draft,
        chat.messageUpdated,
        attached,
      )
    // Legacy rows share the chat timestamp. The most recent document is last
    // in storage order, so add it first before the stable sort.
    const documents = chat.documents ?? []
    for (let i = documents.length - 1; i >= 0; i--) {
      const { turn, text, edited } = documents[i]
      add(turn, draftTitle(chat.turns[turn]?.prompt ?? '', 'Untitled draft'), text, edited)
    }
    if (chat.file) add('file', draftTitle(chat.file.name, 'Untitled file'), chat.file.text, chat.file.edited)
  }
  return drafts.sort((a, b) => b.updated - a.updated || tieOrder(a.target) - tieOrder(b.target))
}
