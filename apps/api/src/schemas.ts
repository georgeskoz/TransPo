import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { OnboardingSchema } from '@transpo/onboarding';

const dir = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'packages', 'onboarding', 'schemas');

/** Onboarding forms shipped with the code, used when no published version exists in the DB. */
export function bundledSchema(chainCodes: string[], driverClass: string): OnboardingSchema | null {
  for (const code of chainCodes) {
    try {
      return JSON.parse(readFileSync(join(dir, `${code.toLowerCase()}.${driverClass}.json`), 'utf8'));
    } catch { /* try the next level up */ }
  }
  return null;
}
