// These settings change future assignments for every tab. Presentation
// choices such as sidebar groups and colors belong to the browser.
/** @param {import('../src/types').Project} p */
export function projectDefaults(p) {
  return {
    workerLimit: p.workerLimit ?? 0,
    model: p.model ?? '',
    effort: p.effort ?? '',
    isolated: !!p.isolated,
    defaultReview: !!p.defaultReview,
  }
}

/**
 * @param {import('../src/types').Project} project
 * @param {ReturnType<typeof projectDefaults>} expected
 */
export function matchesDefaults(project, expected) {
  return (
    !!expected &&
    Object.entries(projectDefaults(project)).every(([field, value]) => expected[field] === value)
  )
}
