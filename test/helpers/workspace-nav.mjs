// Follow the same disclosure as a user, including after a previous navigation
// left More open or a direct link made the active destination visible.
export async function workspaceLink(page, name) {
  const nav = page.getByRole('navigation', { name: 'Workspace', exact: true })
  await nav.waitFor()
  if (name === 'Inbox') return nav.getByRole('button', { name: /Inbox/i })
  const link = nav.getByRole('button', { name, exact: true })
  if (!(await link.count())) await nav.getByRole('button', { name: 'More', exact: true }).press('Enter')
  return link
}
