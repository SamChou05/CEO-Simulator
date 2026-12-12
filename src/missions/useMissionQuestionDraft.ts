import { useState } from 'react'
import { newIntentKey } from '../useIntentKey'
import { useMissionDraft } from './useMissionDraft'

type Fields = {
  stage: string
  owner: string
  to: string
  expectedOwner: string
  text: string
}
type Saved = Fields & { project: string; run: string; key: string; missionId: string }

function read(raw: string, project: string, run: string): Saved | undefined {
  try {
    const row = JSON.parse(raw)
    if (
      row?.project === project &&
      row.run === run &&
      typeof row.missionId === 'string' &&
      row.missionId &&
      typeof row.key === 'string' &&
      row.key.trim() &&
      typeof row.stage === 'string' &&
      typeof row.owner === 'string' &&
      typeof row.to === 'string' &&
      typeof row.expectedOwner === 'string' &&
      typeof row.text === 'string' &&
      row.text.length <= 4000
    )
      return row
  } catch {
    // Never send unrecognized storage as plain question text.
  }
}

export function useMissionQuestionDraft(
  project: string,
  run: string,
  initial?: { id: string; owner?: { id: string } },
) {
  const slot = useMissionDraft('relay:mission-question:v1:' + JSON.stringify([project, run]))
  const saved = slot.text ? read(slot.text, project, run) : undefined
  const [reviewed, review] = useState(slot.text)
  const changed = !!slot.text && reviewed !== slot.text
  const fields: Fields = saved ?? {
    stage: initial?.id ?? '',
    owner: initial?.owner?.id ?? '',
    to: '',
    expectedOwner: '',
    text: '',
  }

  function update(patch: Partial<Fields>) {
    const next = { ...fields, ...patch }
    // useMissionDraft indexes recovery copies by missionId. Here it identifies
    // the local revision only. The actual mission is always the enclosing run.
    const missionId = newIntentKey()
    const same =
      saved &&
      saved.stage === next.stage &&
      saved.to === next.to &&
      saved.expectedOwner === next.expectedOwner &&
      saved.text.trim() === next.text.trim()
    const raw = JSON.stringify({ ...next, project, run, missionId, key: same ? saved.key : missionId })
    if (!slot.setText(raw)) return false
    // Typing after a foreign replacement must not also approve its target.
    if (!changed) review(raw)
    return true
  }

  return {
    fields,
    changed,
    unreadable: !!slot.text && !saved,
    temporary: slot.temporary,
    review: () => review(slot.text),
    update,
    // The closure belongs to this exact revision, even if the HTTP response
    // arrives after navigation, unmount, or another tab's edit.
    clear: () => slot.setText(''),
    requestKey: () => !changed && slot.current() && saved?.key,
  }
}
