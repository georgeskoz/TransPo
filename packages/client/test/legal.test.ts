import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { LEGAL_DOCS, LEGAL_TEXTS, legalText, marketGroup, pendingLegalDocs, requiredLegalDocs } from '../src/index';

const root = fileURLToPath(new URL('../../..', import.meta.url));

describe('legal documents', () => {
  it('has a French and English text for every document, at the version in force', () => {
    for (const d of LEGAL_DOCS) {
      expect(LEGAL_TEXTS[d.id].fr.version, `${d.id} fr`).toBe(d.version);
      expect(LEGAL_TEXTS[d.id].en.version, `${d.id} en`).toBe(d.version);
    }
    expect(Object.keys(LEGAL_TEXTS).sort()).toEqual(LEGAL_DOCS.map((d) => d.id).sort());
  });

  it('marks every text as a draft for a lawyer to review', () => {
    for (const d of LEGAL_DOCS) {
      expect(legalText(d.id, 'fr')).toMatch(/PROJET, à faire réviser par un avocat/);
      expect(legalText(d.id, 'en')).toMatch(/DRAFT, to be reviewed by a .*lawyer/);
    }
  });

  it('is in sync with docs/legal', () => {
    expect(() => execFileSync('node', ['scripts/build-legal.mjs', '--check'], { cwd: root, stdio: 'pipe' })).not.toThrow();
  });

  it('asks Quebec drivers for the three-party contract and Quebec texts', () => {
    expect(marketGroup('CA-QC')).toBe('qc');
    expect(marketGroup('CA-QC-GATINEAU')).toBe('qc');
    expect(marketGroup('CA-ON-OTTAWA')).toBe('other');
    expect(marketGroup(undefined)).toBe('other');
    expect(requiredLegalDocs('driver', 'CA-QC').map((d) => d.id)).toEqual(['privacy-qc', 'terms-driver-qc', 'driver-contract-qc']);
    expect(requiredLegalDocs('driver', 'CA-ON').map((d) => d.id)).toEqual(['privacy-ca', 'terms-driver-ca']);
    expect(requiredLegalDocs('rider', 'CA-QC').map((d) => d.id)).toEqual(['terms-rider', 'privacy-qc']);
  });

  it('re-prompts only for documents whose version changed', () => {
    const accepted: { document: string; version: string }[] = requiredLegalDocs('rider', 'CA-QC').map((d) => ({ document: d.id, version: d.version }));
    expect(pendingLegalDocs('rider', 'CA-QC', accepted)).toEqual([]);
    accepted[0] = { document: 'terms-rider', version: '2000-01-01' };
    expect(pendingLegalDocs('rider', 'CA-QC', accepted).map((d) => d.id)).toEqual(['terms-rider']);
  });
});
