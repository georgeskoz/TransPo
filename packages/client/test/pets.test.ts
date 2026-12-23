import { expect, it } from 'vitest';
import { petText, t } from '../src/index';

it('tells the driver the pet size and what it is, and when the size was not given', () => {
  expect(petText({ pet_size: 'small', pet_note: 'chat dans une cage' }, t('fr'))).toBe('Animal (petit, chat dans une cage)');
  expect(petText({ pet_size: 'large' }, t('en'))).toBe('Pet (large)');
  expect(petText({}, t('en'))).toBe('Pet (size not given)');
});
