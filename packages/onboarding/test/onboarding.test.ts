import { describe, expect, it } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { allPermitsVerified, permitFieldKeys, validateSubmission, type OnboardingSchema } from '../src/index';

const dir = join(__dirname, '..', 'schemas');
const load = (f: string) => JSON.parse(readFileSync(join(dir, f), 'utf8')) as OnboardingSchema;
const QC = load('ca-qc.taxi_and_delivery.json');
const OTT = load('ca-on-ottawa.taxi_and_delivery.json');
const COURIER = load('ca.delivery_only.json');
const NOW = new Date('2026-12-07T12:00:00Z');
const doc = (issued_at = '2026-12-01') => ({ storage_key: 'k', issued_at });

describe('schema files', () => {
  it('every schema has unique field keys and bilingual labels', () => {
    for (const f of readdirSync(dir)) {
      const s = load(f);
      const keys = s.sections.flatMap((x) => x.fields.map((y) => y.key));
      expect(new Set(keys).size).toBe(keys.length);
      for (const field of s.sections.flatMap((x) => x.fields)) {
        expect(typeof field.label === 'object' && field.label.fr && field.label.en, `${f}:${field.key}`).toBeTruthy();
      }
    }
  });

  it('delivery-only never grants taxi', () => {
    expect(COURIER.capabilities_granted.can_drive_taxi).toBe(false);
    expect(COURIER.grants_permits.some((p) => p.endsWith(':taxi'))).toBe(false);
  });
});

describe('Quebec taxi submission', () => {
  const good = {
    qc_class5_license: { storage_key: 'k', ocr: { conditions: [] } }, saaq_authorized_permit: doc(), mandatory_training_cert: doc(),
    french_proficiency: true, qc_police_check: doc(), gst_number: '123456789RT0001', qst_number: '1234567890 TQ0001',
    saaq_mechanical_inspection: doc(), commercial_insurance: doc(),
  };

  it('accepts a complete submission (spaces in tax numbers are tolerated)', () => {
    expect(validateSubmission(QC, good, NOW)).toEqual([]);
  });

  it('flags missing fields, bad QST format, unticked French attestation and stale police checks', () => {
    const errs = validateSubmission(QC, { ...good, qst_number: '12345TQ', french_proficiency: false, qc_police_check: doc('2026-01-01'), commercial_insurance: undefined }, NOW);
    expect(errs).toEqual(expect.arrayContaining([
      { key: 'qst_number', code: 'pattern' },
      { key: 'french_proficiency', code: 'must_accept' },
      { key: 'qc_police_check', code: 'too_old' },
      { key: 'commercial_insurance', code: 'required' },
    ]));
  });

  it('rejects licences with probationary/learner conditions', () => {
    const errs = validateSubmission(QC, { ...good, qc_class5_license: { storage_key: 'k', ocr: { conditions: ['X'] } } }, NOW);
    expect(errs).toContainEqual({ key: 'qc_class5_license', code: 'condition_rejected' });
  });
});

describe('Ottawa and courier rules', () => {
  it('requires a driving abstract under 30 days old', () => {
    const errs = validateSubmission(OTT, { driving_abstract: doc('2026-10-01') }, NOW);
    expect(errs).toContainEqual({ key: 'driving_abstract', code: 'too_old' });
  });

  it('needs a readable issue date on documents with an age limit', () => {
    expect(validateSubmission(OTT, { driving_abstract: { storage_key: 'k' } }, NOW)).toContainEqual({ key: 'driving_abstract', code: 'required' });
    expect(validateSubmission(OTT, { driving_abstract: { storage_key: 'k', issued_at: 'yesterday' } }, NOW)).toContainEqual({ key: 'driving_abstract', code: 'pattern' });
    expect(validateSubmission(OTT, { mto_safety_cert: { storage_key: 'k' } }, NOW).map((e) => e.key)).not.toContain('mto_safety_cert');
  });

  it('only requires insurance for motorised couriers', () => {
    const base = { drivers_license_or_id: doc(), standard_criminal_check: doc() };
    expect(validateSubmission(COURIER, { ...base, delivery_mode: 'bicycle' }, NOW)).toEqual([]);
    expect(validateSubmission(COURIER, { ...base, delivery_mode: 'car' }, NOW)).toEqual([{ key: 'auto_insurance', code: 'required' }]);
    expect(permitFieldKeys(COURIER, { delivery_mode: 'car' })).toContain('auto_insurance');
    expect(permitFieldKeys(COURIER, { delivery_mode: 'bicycle' })).not.toContain('auto_insurance');
  });

  it('unlocks only when every permit document is verified and unexpired', () => {
    const keys = permitFieldKeys(OTT);
    const all = keys.map((k) => ({ permit_type: k, verified_status: 'verified', expires_at: '2027-06-01' }));
    expect(allPermitsVerified(OTT, all, {}, NOW)).toBe(true);
    expect(allPermitsVerified(OTT, all.slice(1), {}, NOW)).toBe(false);
    const expired = all.map((p, i) => (i === 0 ? { ...p, expires_at: '2026-11-01' } : p));
    expect(allPermitsVerified(OTT, expired, {}, NOW)).toBe(false);
  });
});
