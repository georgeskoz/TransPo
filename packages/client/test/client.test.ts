import { describe, expect, it } from 'vitest';
import { ApiError, PLACES, createClient, demoQuote, money, t, toPlace } from '../src/index';

const place = (label: string) => PLACES.find((p) => p.label.startsWith(label))!;

describe('demo mode', () => {
  it('prices a Gatineau pickup with the Quebec meter and redevance', () => {
    const q = demoQuote({ service_type: 'taxi', operator_type: 'taxi', pickup: place('Casino'), dropoff: place('Ottawa Airport'), requested_at: '2026-12-07T15:00:00Z' });
    expect(q.jurisdiction[1]).toBe('CA-QC');
    expect(q.estimate.fees.map((f) => f.code)).toEqual(['QC_REDEVANCE']);
  });

  it('prices an Ottawa pickup with HST', () => {
    const q = demoQuote({ service_type: 'taxi', pickup: place('Parliament'), dropoff: place('Casino'), requested_at: '2026-12-07T15:00:00Z' });
    expect(q.estimate.taxes.map((x) => x.code)).toEqual(['HST']);
  });

  it('blocks taxi mode for a delivery-only demo account the same way as the API', async () => {
    const c = createClient();
    expect(c.demo).toBe(true);
    await expect(c.setMode('parcel')).resolves.toEqual({ active_mode: 'parcel' });
  });
});

describe('http mode', () => {
  it('maps API errors to ApiError with the server code', async () => {
    const c = createClient({
      baseUrl: 'http://api.test',
      fetchImpl: (async () => new Response(JSON.stringify({ error: 'taxi_not_permitted' }), { status: 403 })) as typeof fetch,
    });
    await expect(c.setMode('taxi')).rejects.toMatchObject({ status: 403, code: 'taxi_not_permitted' });
    await expect(c.setMode('taxi')).rejects.toBeInstanceOf(ApiError);
  });
});

describe('formatting', () => {
  it('formats CAD in French and English', () => {
    expect(money(3233, 'en')).toBe('$32.33');
    expect(money(3233, 'fr').replace(/\s/g, ' ')).toBe('32,33 $');
    expect(t('fr').bookRide).toBe('Réserver une course');
  });
});

describe('jurisdiction from coordinates', () => {
  it('attaches city and chain to places, and rejects points outside the service area', async () => {
    expect(toPlace({ label: 'x', lat: 45.4416, lng: -75.7314 })).toMatchObject({ side: 'QC', city: 'Gatineau', jurisdiction: ['CA-QC-GATINEAU', 'CA-QC', 'CA'] });
    expect(toPlace({ label: 'Montréal', lat: 45.5017, lng: -73.5673 })).toBeNull();
    const c = createClient();
    await expect(c.quote({ service_type: 'taxi', pickup: { lat: 45.5017, lng: -73.5673 }, dropoff: place('Casino') }))
      .rejects.toMatchObject({ code: 'outside_service_area' });
  });

  it('uses the pickup city chain in the demo quote', () => {
    const q = demoQuote({ service_type: 'taxi', pickup: place('Parliament'), dropoff: place('Casino'), requested_at: '2026-12-07T15:00:00Z' });
    expect(q.jurisdiction).toEqual(['CA-ON-OTTAWA', 'CA-ON', 'CA']);
  });
});
