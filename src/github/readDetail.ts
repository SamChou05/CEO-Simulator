import type { Action, GitHubRef } from '../types'
import type { Detail } from './model'

// Both interactive and tracked reads must match the original checkout and exact item.
export async function readDetail(act: Action, { repo, kind, number }: GitHubRef) {
  const response = await act('githubDetail', { repo, kind, number })
  const item: Detail = response?.item
  const origin = response?.repo
  if (
    typeof origin !== 'string' ||
    origin.toLowerCase() !== repo.toLowerCase() ||
    item?.kind !== kind ||
    item.number !== number ||
    item.url !== `https://github.com/${origin}/${kind === 'pr' ? 'pull' : 'issues'}/${number}`
  )
    throw new Error('The item or repository changed. Check the project origin and refresh GitHub.')
  return { item, origin }
}
