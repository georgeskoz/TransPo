/** Taxi option "Pet": the size asked at booking, matched with the largest pet the driver takes (Preferences). */
import type { Strings } from './i18n';

export const PET_SIZES = ['small', 'medium', 'large'] as const;
export type PetSize = (typeof PET_SIZES)[number];

/** "Pet (small, cat in a carrier)" on the offer and the trip; says so when the size wasn't given (older app). */
export function petText(p: { pet_size?: PetSize | null; pet_note?: string | null }, s: Strings): string {
  const size = p.pet_size ? s.petSizes[p.pet_size].toLowerCase() : s.petSizeUnknown;
  return `${s.optionPet} (${[size, p.pet_note].filter(Boolean).join(', ')})`;
}
