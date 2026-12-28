/** Focus `target` only when nothing has the focus, e.g. after the focused element was removed from the page. */
export function focusIfLost(target: HTMLElement | null | undefined): void {
  if (document.activeElement === null || document.activeElement === document.body) target?.focus();
}
