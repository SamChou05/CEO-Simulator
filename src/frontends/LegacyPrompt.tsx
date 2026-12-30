import { useSession } from '../desks/data'
import { useDesign } from '../design/WorkspaceDesign'
import { designerBook } from './designerBook'

// Old versions saved a single unsent Coding request without a project ID.
// Let its author claim it explicitly instead of displaying it in every project.
export function LegacyPrompt({ kind }: { kind: 'full' | 'tools' }) {
  const key = kind === 'full' ? 'relay:frontend-prompt:coding' : 'relay:builder-prompt:coding'
  const scope = useDesign()!.frontend.draftScope
  const [old, clear] = useSession(key, '', (v) => typeof v === 'string' && v.length <= 4000)
  if (!old || scope === 'coding') return null
  return (
    <button
      className="btn"
      type="button"
      onClick={async () => {
        const book = designerBook(scope)
        if (book.slot(kind).text) return
        await book.write(kind, old)
        if (book.slot(kind).saved?.text === old) clear('')
      }}
    >
      Recover earlier unassigned Coding prompt
    </button>
  )
}
