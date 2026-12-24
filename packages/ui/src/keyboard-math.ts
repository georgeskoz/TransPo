/** How much of a view (its bottom edge at `bottom`) the keyboard covers, in points. Window coordinates. */
export const keyboardOverlap = (bottom: number, keyboardTop: number) => Math.max(0, Math.round(bottom - keyboardTop));

/** Space kept under the field being typed in: its hint, the first suggestions, or the next button. */
export const REVEAL_ROOM = 140;
const REVEAL_TOP = 28;

/**
 * How far to scroll so the field and the room under it show in what is left of the scroll view
 * (0 = already fine, negative = up). When both can't fit, the field itself wins.
 */
export function revealDelta(view: { top: number; bottom: number }, field: { top: number; bottom: number }): number {
  const toTop = field.top - (view.top + REVEAL_TOP);
  if (toTop < 0) return toTop;
  return Math.max(0, Math.min(field.bottom + REVEAL_ROOM - view.bottom, toTop));
}
