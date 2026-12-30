// Each store owns a separate listener so finishing a chat save cannot
// accidentally remove the warning for a pending app session (or vice versa).
export function protectWork() {
  const warn = (event: Event) => {
    event.preventDefault()
    if (event.type === 'beforeunload') event.returnValue = true
  }
  return (unsaved: boolean) => {
    for (const event of ['beforeunload', 'relay:can-quit']) {
      if (unsaved) window.addEventListener(event, warn)
      else window.removeEventListener(event, warn)
    }
  }
}
