// Who a receipt names (Mr. Kozah 2026-12-19): taxi receipts show the operator (Pro Taxi) under its
// legal name with "Powered by TransPo"; delivery receipts are TransPo's own, never an operator's.
import { describe, expect, it } from 'vitest';
import { defaultMarket, presets, quote, type MarketSettings } from '@transpo/pricing';
import { buildReceipt } from '../src/payments/receipts';

const proTaxi = {
  code: 'PRO_TAXI', legal_name: 'Pro Taxi Gatineau Inc.', display_name: 'Pro Taxi', gst_hst_number: '123456789RT0001',
  qst_number: '1234567890TQ0001', neq: null, ctq_number: null, address: '1 rue Test, Gatineau', logo_url: null, services: ['taxi', 'parcel'] as const,
};
const market: MarketSettings = {
  ...defaultMarket(0.25), id: 'm1', market: 'CA-QC',
  brand: { name: 'Pro Taxi', tagline_fr: null, tagline_en: null, powered_by: true, logo_url: null, color: '#F2B705' },
  operator: { ...proTaxi, services: ['taxi', 'parcel'] }, parcel_operator: { ...proTaxi, services: ['taxi', 'parcel'] },
  receipt: { show_operator: true },
};
const platform = { name: 'TransPo Inc.', gst_hst_number: '111111111RT0001', qst_number: '1111111111TQ0001' };

function receipt(service_type: 'taxi' | 'parcel') {
  const q = quote(service_type === 'taxi' ? presets.CTQ_DAY : presets.PARCEL_DAY, presets.QC_TAX, { service_type, operator_type: service_type === 'taxi' ? 'taxi' : 'ptc', distance_m: 6000, wait_seconds: 0, platform_fee_rate: 0.25 });
  return buildReceipt({
    id: 't1', service_type, operator_type: 'taxi', pickup_address: null, dropoff_address: null, requested_at: new Date(), completed_at: new Date(),
    distance_m: 6000, quote: q, final_quote: null, charged_cents: q.total_cents, jurisdiction_code: 'CA-QC-GATINEAU', driver_name: 'Camille',
    driver_gst_hst_number: '222222222RT0001', driver_qst_number: '2222222222TQ0001',
  }, { remitter: 'driver', platform, market });
}

describe('receipt operator and seller', () => {
  it('taxi: Pro Taxi under its legal name, with address and GST/QST, powered by TransPo', () => {
    const r = receipt('taxi');
    expect(r.brand.name).toBe('Pro Taxi');
    expect(r.brand.powered_by_en).toMatch(/TransPo/);
    expect(r.operator).toMatchObject({ legal_name: 'Pro Taxi Gatineau Inc.', address: '1 rue Test, Gatineau', gst_hst_number: '123456789RT0001', qst_number: '1234567890TQ0001' });
  });
  it('delivery: TransPo is the seller, no operator', () => {
    const r = receipt('parcel');
    expect(r.brand.name).toBe('TransPo');
    expect(r.operator).toBeNull();
    expect(r.supplier).toEqual({ name: 'TransPo Inc.', gst_hst_number: '111111111RT0001', qst_number: '1111111111TQ0001' });
  });
});
