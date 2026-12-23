import {
  BellRing,
  type LucideIcon,
  BookOpenText,
  ChartNoAxesCombined,
  Files,
  GitCompare,
  GitPullRequest,
  Monitor,
  MessagesSquare,
  SquareTerminal,
  Users,
  Workflow,
} from 'lucide-react'

export const catalog = [
  {
    id: 'discover',
    name: 'Find Codex threads',
    icon: MessagesSquare,
    description: 'Preview history before importing',
  },
  { id: 'missions', name: 'Missions', icon: Workflow, description: 'Plan work and follow dependencies' },
  { id: 'teams', name: 'Team templates', icon: Users, description: 'Save roles and assemble a team' },
  {
    id: 'attention',
    name: 'Attention center',
    icon: BellRing,
    description: 'Review blockers across projects',
  },
  { id: 'usage', name: 'Usage', icon: ChartNoAxesCombined, description: 'Inspect runs and set turn limits' },
  { id: 'files', name: 'Files', icon: Files, description: 'Explore a checkout and cite lines' },
  { id: 'terminal', name: 'Terminal', icon: SquareTerminal, description: 'Run shells and project scripts' },
  { id: 'git', name: 'Changes', icon: GitCompare, description: 'Compare code and request fixes' },
  { id: 'github', name: 'GitHub', icon: GitPullRequest, description: 'Inspect issues and pull requests' },
  { id: 'preview', name: 'Preview', icon: Monitor, description: 'Open local apps and assign feedback' },
  {
    id: 'brief',
    name: 'Project brief',
    icon: BookOpenText,
    description: 'Edit shared context and decisions',
  },
] as const
export const toolIcons = new Map<string, LucideIcon>(catalog.map(({ id, icon }) => [id, icon]))
