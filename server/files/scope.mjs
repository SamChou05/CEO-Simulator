// Shared with the viewer and task editor. Checkout changes require a fresh
// selection, unlike a changed file where the user can keep captured evidence.
export const checkoutChanged =
  'This checkout changed or is no longer available. Refresh the file list and select the lines again.'

export function validCheckoutId(value) {
  return typeof value === 'string' && /^[\w-]{43}$/.test(value)
}
