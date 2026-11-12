export type TaskContent = {
  title: string
  context: string
  files: string
  expected: string
  review: boolean
}
type Template = TaskContent & { id: string; name: string }
export const starters: Omit<Template, 'files' | 'review'>[] = [
  {
    id: 'review',
    name: 'Review changes',
    title: 'Review the current changes for likely regressions.',
    context:
      'Inspect the diff and related tests. Prioritize behavior changes and missing coverage. Leave the code unchanged.',
    expected: 'Findings ordered by impact, with file references, verification steps and suggested fixes.',
  },
  {
    id: 'bug',
    name: 'Fix a bug',
    title: 'Reproduce and fix the reported bug.',
    context: 'Confirm the failure first. Keep the fix focused and add a regression test.',
    expected: 'Root cause, minimal fix, and test results from before and after the change.',
  },
  {
    id: 'coverage',
    name: 'Add test coverage',
    title: 'Add tests for the most important uncovered behaviors.',
    context:
      'Follow existing test conventions. Cover edge cases and failure paths. Avoid changes to production behavior.',
    expected: 'Focused tests, the commands used to verify them, and a short summary of remaining gaps.',
  },
  {
    id: 'plan',
    name: 'Plan a feature',
    title: 'Break the feature into independently verifiable tasks.',
    context:
      'Read the project brief and inspect existing patterns. Identify dependencies, ownership, affected files, and decisions that need my input. Do not edit files or start work.',
    expected: 'A proposed sequence of tasks with acceptance criteria and a test plan.',
  },
]

export function readSaved(raw: string): Template[] {
  if (!raw) return []
  try {
    const rows = JSON.parse(raw)
    return Array.isArray(rows)
      ? rows.filter(
          (row) =>
            row &&
            typeof row.review === 'boolean' &&
            ['name', 'id', 'title', 'files', 'expected', 'context'].every(
              (field) => typeof row[field] === 'string',
            ),
        )
      : []
  } catch {
    return []
  }
}
