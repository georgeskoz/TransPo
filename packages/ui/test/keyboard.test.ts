import { describe, expect, it } from 'vitest';
import { REVEAL_ROOM, keyboardOverlap, revealDelta } from '../src/keyboard-math';

// iPhone, 844 high, keyboard from 508 down.
describe('keyboard', () => {
  it('covers a full page, or only what sticks out above the tab bar, and never less than nothing', () => {
    expect(keyboardOverlap(844, 508)).toBe(336);
    expect(keyboardOverlap(761, 508)).toBe(253);
    expect(keyboardOverlap(480, 508)).toBe(0); // Android already resized the window
  });
  const view = { top: 100, bottom: 508 };
  it('scrolls a covered field up with the room under it', () => {
    expect(revealDelta(view, { top: 600, bottom: 650 })).toBe(650 + REVEAL_ROOM - 508);
  });
  it('leaves a field that already shows with its room', () => {
    expect(revealDelta(view, { top: 200, bottom: 250 })).toBe(0);
  });
  it('scrolls down to a field above the page', () => {
    expect(revealDelta(view, { top: 60, bottom: 110 })).toBeLessThan(0);
  });
  it('keeps the top of the field on screen when room is short', () => {
    expect(revealDelta({ top: 100, bottom: 250 }, { top: 200, bottom: 250 })).toBe(200 - 128);
  });
});
