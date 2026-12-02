interface ClosableView extends HTMLElement {
  renderer?: { render?: () => void } | null
  book?: { destroy?: () => void } | null
  close?: () => void
}

// A redraw after the page leaves the screen throws inside foliate, and the error
// keeps the whole book in memory, so stop redraws first.
export function stopFoliateRedraws(view: ClosableView | null): void {
  if (view?.renderer) view.renderer.render = () => {}
}

export function closeFoliateView(view: ClosableView): void {
  stopFoliateRedraws(view)
  view.close?.()
  view.book?.destroy?.()
  view.remove()
}
