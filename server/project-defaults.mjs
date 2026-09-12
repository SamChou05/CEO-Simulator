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
    // First-assignment receipts and scheduled reviews also use this
    // serialization. Keep the original keys when the policy is off.
    ...(p.effortPolicy &&
      p.effortPolicy !== 'off' && {
        effortPolicy: p.effortPolicy,
        ...(p.leadModel && { leadModel: p.leadModel }),
        ...(p.workerModel && { workerModel: p.workerModel }),
      }),
  }
}

/**
 * @param {import('../src/types').Project} project
 * @param {ReturnType<typeof projectDefaults>} expected
 */
export function matchesDefaults(project, expected) {
  const current = projectDefaults(project)
  return (
    !!expected &&
    // The current projection no longer has this key after disabling.
    (expected.effortPolicy === undefined ? 'off' : expected.effortPolicy) ===
      (project.effortPolicy ?? 'off') &&
    expected.leadModel === current.leadModel &&
    expected.workerModel === current.workerModel &&
    Object.entries(current).every(([field, value]) => expected[field] === value)
  )
}
