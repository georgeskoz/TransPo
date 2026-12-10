/**
 * French and English coverage for the whole repo. Fails when a string exists in one language only,
 * is empty, when the API can send an error code the apps cannot explain in both languages, when a
 * price line has no French and English name, or when a screen gets text written straight into it
 * instead of going through the dictionaries.
 *
 * Dictionaries checked: the app strings (src/i18n.ts), API error messages (src/errors.ts), the admin
 * portal (apps/admin-portal/src/i18n/strings.ts), price line names and portal validation messages
 * (packages/pricing), onboarding forms (packages/onboarding/schemas), legal texts (docs/legal).
 */
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';
import { API_ERRORS, LEGAL_DOCS, UI_STRINGS, deviceLocale, errorText, localeFromTag } from '../src/index';
import { EXAMPLE_PARCEL_SURCHARGES, LINE_LABELS, SETTINGS_MESSAGES, presets } from '@transpo/pricing';
const ROOT = join(__dirname, '../../..');
// The portal is outside this package's tsconfig: load its dictionary at run time.
const portalPath = join(ROOT, 'apps/admin-portal/src/i18n/strings.ts');
const { PORTAL_STRINGS } = (await import(/* @vite-ignore */ portalPath)) as { PORTAL_STRINGS: Record<'fr' | 'en', unknown> };

/** Every leaf of a dictionary as path -> value (functions are called with sample arguments). */
function leaves(o: unknown, path = '', out = new Map<string, unknown>()): Map<string, unknown> {
  if (o && typeof o === 'object' && !Array.isArray(o)) {
    for (const [k, v] of Object.entries(o)) leaves(v, path ? `${path}.${k}` : k, out);
  } else out.set(path, o);
  return out;
}

function sample(fn: (...a: unknown[]) => unknown): unknown {
  const args = Array.from({ length: fn.length }, (_, i) => (i % 2 ? 2 : 'X'));
  return fn(...args);
}

/** Same keys in both languages, no empty strings, functions in both with the same number of arguments. */
function expectParity(name: string, fr: unknown, en: unknown) {
  const a = leaves(fr), b = leaves(en);
  const onlyFr = [...a.keys()].filter((k) => !b.has(k));
  const onlyEn = [...b.keys()].filter((k) => !a.has(k));
  expect(onlyFr, `${name}: missing in English`).toEqual([]);
  expect(onlyEn, `${name}: missing in French`).toEqual([]);
  const problems: string[] = [];
  for (const [k, v] of a) {
    const w = b.get(k);
    if (typeof v !== typeof w) { problems.push(`${k}: ${typeof v} in French, ${typeof w} in English`); continue; }
    if (typeof v === 'function') {
      if (v.length !== (w as () => unknown).length) problems.push(`${k}: different arguments`);
      const x = sample(v as never), y = sample(w as never);
      if (typeof x === 'string' && !x.trim()) problems.push(`${k}: empty French text`);
      if (typeof y === 'string' && !y.trim()) problems.push(`${k}: empty English text`);
    }
    if (typeof v === 'string' && !v.trim()) problems.push(`${k}: empty French text`);
    if (typeof w === 'string' && !w.trim()) problems.push(`${k}: empty English text`);
  }
  expect(problems, name).toEqual([]);
}

function files(dir: string, ext: RegExp, out: string[] = []): string[] {
  if (!existsSync(dir)) return out;
  for (const f of readdirSync(dir)) {
    if (f === 'node_modules' || f === '.next' || f === 'dist' || f.startsWith('.')) continue;
    const p = join(dir, f);
    if (statSync(p).isDirectory()) files(p, ext, out);
    else if (ext.test(f)) out.push(p);
  }
  return out;
}

describe('dictionaries are complete in French and English', () => {
  it('rider and driver apps', () => expectParity('UI_STRINGS', UI_STRINGS.fr, UI_STRINGS.en));
  it('API error messages', () => expectParity('API_ERRORS', API_ERRORS.fr, API_ERRORS.en));
  it('admin portal', () => expectParity('PORTAL_STRINGS', PORTAL_STRINGS.fr, PORTAL_STRINGS.en));
  it('portal validation messages', () => expectParity('SETTINGS_MESSAGES', SETTINGS_MESSAGES.fr, SETTINGS_MESSAGES.en));
  it('price line names', () => {
    for (const [code, l] of Object.entries(LINE_LABELS)) {
      expect(l.fr.trim(), `${code} fr`).not.toBe('');
      expect(l.en.trim(), `${code} en`).not.toBe('');
    }
  });
  it('legal document titles', () => {
    for (const d of LEGAL_DOCS) expect(d.title.fr && d.title.en, d.id).toBeTruthy();
  });
});

describe('every API error code has a French and English message', () => {
  // Codes the API sends: { error: 'code' }, { error: x ? 'a' : 'b' }, new SomethingError(..., 'code'), and
  // the parcel proof codes built from a condition.
  const src = files(join(ROOT, 'apps/api/src'), /\.ts$/).map((f) => readFileSync(f, 'utf8')).join('\n');
  const codes = new Set<string>();
  const add = (re: RegExp) => { for (const m of src.matchAll(re)) for (const c of m.slice(1)) if (c) codes.add(c); };
  add(/error:\s*'([a-z][a-z0-9_]+)'/g);
  add(/error:\s*[^,}\n]*\?\s*'([a-z][a-z0-9_]+)'\s*:\s*'([a-z][a-z0-9_]+)'/g);
  add(/(?:Payment|Proof|Document|Gateway)Error\((?:[^()'"]*?,\s*)?'([a-z][a-z0-9_]+)'/g);
  add(/new GatewayError\([^,]+,\s*'([a-z][a-z0-9_]+)'/g);
  add(/'(delivery_(?:pin|photo|proof)_required)'/g);

  it('finds the codes', () => expect(codes.size).toBeGreaterThan(60));
  it('all of them are translated', () => {
    const missing = [...codes].filter((c) => !(c in API_ERRORS.fr) || !(c in API_ERRORS.en)).sort();
    expect(missing, 'add these to packages/client/src/errors.ts').toEqual([]);
  });
  it('errorText never shows a raw code or English detail', () => {
    expect(errorText({ code: 'trip_not_found', status: 404, message: 'x' }, 'fr')).toBe('Course introuvable.');
    expect(errorText({ code: 'trip_not_found', status: 404 }, 'en')).toBe('Trip not found.');
    expect(errorText({ code: 'insufficient_funds', status: 402 }, 'fr')).toBe(API_ERRORS.fr.card_declined);
    expect(errorText({ code: 'something_new', status: 500 }, 'en')).toBe(API_ERRORS.en.internal_error);
    expect(errorText(new TypeError('Failed to fetch'), 'fr')).toBe(API_ERRORS.fr.network);
    expect(errorText(new Error('boom'), 'en')).toBe(API_ERRORS.en.unknown);
  });
});

describe('price lines', () => {
  it('every fee, surcharge and tax in the presets and seeds has a French and English name', () => {
    const codes = new Set<string>(['GST', 'QST', 'HST']);
    const walk = (o: unknown) => {
      if (Array.isArray(o)) o.forEach(walk);
      else if (o && typeof o === 'object') {
        const r = o as Record<string, unknown>;
        if (typeof r.code === 'string' && typeof r.label === 'string') codes.add(r.code);
        Object.values(r).forEach(walk);
      }
    };
    walk(presets); walk(EXAMPLE_PARCEL_SURCHARGES);
    for (const f of files(join(ROOT, 'db'), /\.sql$/)) {
      for (const m of readFileSync(f, 'utf8').matchAll(/"code"\s*:\s*"([A-Z][A-Z0-9_]+)"\s*,\s*"label"/g)) codes.add(m[1]!);
    }
    const missing = [...codes].filter((c) => !LINE_LABELS[c]);
    expect(missing, 'add these to packages/pricing/src/labels.ts').toEqual([]);
  });
});

describe('onboarding forms', () => {
  it('every label, title and hint is in French and English', () => {
    const missing: string[] = [];
    for (const f of files(join(ROOT, 'packages/onboarding/schemas'), /\.json$/)) {
      const walk = (o: unknown, p: string) => {
        if (Array.isArray(o)) o.forEach((x, i) => walk(x, `${p}[${i}]`));
        else if (o && typeof o === 'object') {
          for (const [k, v] of Object.entries(o)) {
            if (['label', 'title', 'hint', 'description'].includes(k)) {
              const l = v as { fr?: string; en?: string };
              if (typeof v === 'string' || !l?.fr?.trim() || !l?.en?.trim()) missing.push(`${relative(ROOT, f)} ${p}.${k}`);
            } else walk(v, `${p}.${k}`);
          }
        }
      };
      walk(JSON.parse(readFileSync(f, 'utf8')), '');
    }
    expect(missing).toEqual([]);
  });
});

describe('legal documents', () => {
  const dir = join(ROOT, 'docs/legal');
  it('each document exists in both languages', () => {
    if (!existsSync(join(dir, 'fr')) && !existsSync(join(dir, 'en'))) return; // texts not added yet
    const list = (l: string) => (existsSync(join(dir, l)) ? readdirSync(join(dir, l)).filter((f) => f.endsWith('.md')).sort() : []);
    expect(list('en')).toEqual(list('fr'));
    for (const l of ['fr', 'en']) for (const f of list(l)) expect(readFileSync(join(dir, l, f), 'utf8').trim().length, `${l}/${f}`).toBeGreaterThan(200);
  });
});

describe('screens use the dictionaries', () => {
  // Text written straight into a screen is in one language only. Allowed: brand names, language names,
  // and screens that already show both languages side by side.
  const ALLOWED = new Set(['TransPo', 'PDF', 'CSV', 'Français', 'English', 'Oups', 'Langue / Language', 'Accueil / Home', 'Cette page n’existe pas / This page doesn’t exist']);
  const dirs = ['apps/admin-portal/src', 'apps/rider-app/app', 'apps/rider-app/src', 'apps/driver-app/app', 'apps/driver-app/src', 'packages/ui/src'];
  const tsx = dirs.flatMap((d) => files(join(ROOT, d), /\.tsx$/));

  it('no JSX text or labels outside the dictionaries', () => {
    const found: string[] = [];
    for (const f of tsx) {
      const lines = readFileSync(f, 'utf8').split('\n');
      lines.forEach((line, i) => {
        if (/^\s*(\*|\/\/|\/\*)/.test(line)) return;
        const hits = [
          ...[...line.matchAll(/>\s*([A-Za-zÀ-ÿ][^<>{}=]*?)\s*<\//g)].map((m) => m[1]!),
          ...[...line.matchAll(/\b(?:title|label|placeholder|aria-label|accessibilityLabel|alt|sub|hint)="([^"]*[A-Za-zÀ-ÿ][^"]*)"/g)].map((m) => m[1]!),
        ];
        // Single letters (map pins A / B) and amounts ("+1 km") are not words.
        for (const h of hits) if (!ALLOWED.has(h.trim()) && !/^[A-Z]$|^[+−-]?\d/.test(h.trim())) found.push(`${relative(ROOT, f)}:${i + 1} "${h.trim()}"`);
      });
    }
    expect(found).toEqual([]);
  });

  it('portal pages keep their French in the dictionary', () => {
    // Every portal word lives in src/i18n/strings.ts. The login, account deletion and public legal index
    // pages carry their own small fr/en dictionaries (typed, so both languages are required).
    const own = new Set(['login/page.tsx', 'delete-account/page.tsx', 'legal/page.tsx']);
    const found: string[] = [];
    for (const f of files(join(ROOT, 'apps/admin-portal/src/app'), /\.tsx?$/)) {
      if ([...own].some((o) => f.endsWith(o))) continue;
      readFileSync(f, 'utf8').split('\n').forEach((line, i) => {
        if (/^\s*(\*|\/\/|\/\*)/.test(line)) return;
        if (/[À-ÖØ-öø-ÿ’«»]/.test(line.replace(/Français/g, ''))) found.push(`${relative(ROOT, f)}:${i + 1}`);
      });
    }
    expect(found).toEqual([]);
  });
});

describe('language detection', () => {
  it('English devices get English; everything else French first', () => {
    expect(localeFromTag('en-CA')).toBe('en');
    expect(localeFromTag('en_US')).toBe('en');
    expect(localeFromTag('en')).toBe('en');
    expect(localeFromTag('fr-CA')).toBe('fr');
    expect(localeFromTag('es-MX')).toBe('fr');
    expect(localeFromTag('')).toBe('fr');
    expect(localeFromTag(undefined)).toBe('fr');
    expect(['fr', 'en']).toContain(deviceLocale());
  });
});

describe('messages already written for the user', () => {
  it('errorText shows them as they are instead of "something went wrong"', async () => {
    const { UserMessage, errorText } = await import('../src/errors');
    expect(errorText(new UserMessage('Ajoutez une carte dans Compte avant de réserver.'), 'fr')).toBe('Ajoutez une carte dans Compte avant de réserver.');
    expect(errorText(new Error('boom'), 'en')).not.toBe('boom');
  });
});
