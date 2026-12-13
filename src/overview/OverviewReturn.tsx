import { useLayoutEffect, useState } from 'react'
import { ArrowLeft } from 'lucide-react'
import { isProjectPage, titles, type Nav, type Page, type projectPages } from '../Work'
import { unique } from '../records'
import type { Project } from '../types'
import './overview-return.css'

type Visit = { id: string; page: (typeof projectPages)[number]; demo?: boolean }
const key = 'relay:overview-return:v1'

function readVisit(): Visit | undefined {
  try {
    const saved = JSON.parse(sessionStorage.getItem(key) || 'null')
    if (typeof saved?.id === 'string' && isProjectPage(saved.page) && typeof saved.demo === 'boolean')
      return saved
    // A new tab can start on Overview with an existing workspace selection.
    const id = localStorage.getItem('relay:project')
    const page = localStorage.getItem('relay:view')
    if (id && isProjectPage(page)) return { id, page }
  } catch {
    // Keep tracking visits in memory if tab storage is unavailable.
  }
}

type Props = { page: Page; project: Project; projects: Project[]; tags: Map<string, string>; nav: Nav }

export function OverviewReturn({ page, project, projects, tags, nav }: Props) {
  const [last, remember] = useState(readVisit)
  const { id, demo } = project
  useLayoutEffect(() => {
    // A thread or brief opened from a global page can change the selected
    // project. Only a visible Office, Map or List changes the return target.
    if (!isProjectPage(page)) return
    const visit = { id, page, demo: !!demo }
    remember(visit)
    try {
      sessionStorage.setItem(key, JSON.stringify(visit))
    } catch {
      // A full storage quota must not prevent navigation.
    }
  }, [id, demo, page])

  if (page !== 'overview' || !last) return null
  const target = unique(projects, last.id)
  if (!target || !!target.demo !== (last.demo ?? !!demo)) return null
  const view = titles[last.page]
  const tag = tags.get(target.id)
  const label = ['Back to ' + target.name, tag, view].filter(Boolean).join(' · ')
  return (
    <button
      type="button"
      className="ov-return"
      aria-label={label}
      title={label}
      onClick={() => nav(last.page, target)}
    >
      <ArrowLeft size={15} aria-hidden />
      Back to <strong>{target.name}</strong>
      {tag && <bdi className="project-tag">{tag}</bdi>} · {view}
    </button>
  )
}
