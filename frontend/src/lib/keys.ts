/**
 * Passes a key pressed inside a mail's frame to the app's shortcuts, as if it
 * had been pressed on the page.
 */
export function forwardKey(key: string, repeat: boolean) {
  window.dispatchEvent(
    new KeyboardEvent('keydown', { key, repeat, cancelable: true }),
  );
}

/**
 * Whether a shortcut key belongs to the element it was pressed on: text goes
 * into a field, and Enter works the button that has the focus.
 */
export function keyTaken(event: KeyboardEvent): boolean {
  const target = event.target instanceof Element ? event.target : null;
  if (!target) return false;
  if (
    target.closest(
      'textarea, select, [contenteditable="true"], [role="dialog"], .composer, input:not([type="checkbox"], [type="radio"])',
    )
  )
    return true;
  return (
    (event.key === 'Enter' || event.key === ' ') &&
    target.closest(
      'button, a, summary, input, [role="button"], [role="option"], [role="menuitem"], [role="tab"]',
    ) !== null
  );
}
