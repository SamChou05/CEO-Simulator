// A docked Files pane can share the workspace with an editor, terminal and
// chat. An uncovered pane does not own shortcuts or delayed focus by default.
export function filesTarget(host: HTMLElement, target: EventTarget | null = document.activeElement) {
  const dock = host.closest('.files-view[data-files-docked="true"]')
  return !dock || (target instanceof Node && dock.contains(target))
}

export function selectField(input: HTMLInputElement | null) {
  if (input?.getClientRects().length && filesTarget(input) && !input.closest('[inert]')) input.select()
}
