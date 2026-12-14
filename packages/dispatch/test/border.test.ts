import { describe, expect, it } from 'vitest';
import {
  DEFAULT_TAXI_LICENSING, MemoryDriverStore, taxiLicensingFromEnv, StraightLineEta, dispatchTaxi, parcelPermitRules, taxiPermitRules,
  type DriverState, type OfferChannel,
} from '../src/index';

const OTTAWA = ['CA-ON-OTTAWA', 'CA-ON', 'CA'];
const GATINEAU = ['CA-QC-GATINEAU', 'CA-QC', 'CA'];
const PARLIAMENT = { lat: 45.4236, lng: -75.7009 };
const RIDEAU_CENTRE = { lat: 45.4255, lng: -75.6925 };
const LANSDOWNE = { lat: 45.4019, lng: -75.6835 };

const base = (id: string, at: { lat: number; lng: number }, permits: string[]): DriverState => ({
  driver_id: id, ...at, can_drive_taxi: true, can_deliver_parcel: true, active_mode: 'both', permits,
  active_trip_type: 'none', load_units: 0, capacity_units: 6, waypoints: [], acceptance_rate: 0.9,
});
const acceptAll: OfferChannel & { log: string[] } = { log: [], async offer(id) { this.log.push(id); return 'accepted'; } };

describe('taxi licensing across the Ottawa River', () => {
  it('Ottawa pickups need an Ottawa taxi licence, Gatineau pickups a Quebec one', () => {
    expect(taxiPermitRules(OTTAWA, GATINEAU)).toEqual({ required: ['CA-ON-OTTAWA:taxi'], alternatives: [] });
    expect(taxiPermitRules(GATINEAU, OTTAWA)).toEqual({ required: ['CA-QC:taxi'], alternatives: [] });
  });

  it('by default a Gatineau taxi cannot take an Ottawa pickup, even back to Quebec', async () => {
    const store = new MemoryDriverStore();
    store.upsert(base('gatineau-cab', RIDEAU_CENTRE, ['CA-QC:taxi']));
    const rules = taxiPermitRules(OTTAWA, GATINEAU)!;
    const out = await dispatchTaxi(
      { trip_id: 't', service_type: 'taxi', pickup: PARLIAMENT, required_permits: rules.required, alternative_permits: rules.alternatives },
      { store, eta: new StraightLineEta(), channel: acceptAll },
    );
    expect(out.status).toBe('no_drivers_nearby');
  });

  it('if a return-pickup rule is switched on, local drivers still get the first offer', async () => {
    const cfg = { ...DEFAULT_TAXI_LICENSING, allow_return_pickup: { 'CA-ON-OTTAWA': true, 'CA-QC': true } };
    const rules = taxiPermitRules(OTTAWA, GATINEAU, cfg)!;
    expect(rules.alternatives).toEqual([['CA-QC:taxi']]);

    const store = new MemoryDriverStore();
    store.upsert(base('gatineau-cab-closer', RIDEAU_CENTRE, ['CA-QC:taxi']));
    store.upsert(base('ottawa-cab-farther', LANSDOWNE, ['CA-ON-OTTAWA:taxi']));
    const ch: OfferChannel & { log: string[] } = { log: [], async offer(id) { this.log.push(id); return 'declined'; } };
    await dispatchTaxi(
      { trip_id: 't', service_type: 'taxi', pickup: PARLIAMENT, required_permits: rules.required, alternative_permits: rules.alternatives },
      { store, eta: new StraightLineEta(), channel: ch },
    );
    expect(ch.log).toEqual(['ottawa-cab-farther', 'gatineau-cab-closer']);
  });

  it('TAXI_RETURN_PICKUP turns return pickups on per pickup side, off by default', () => {
    expect(taxiLicensingFromEnv({}).allow_return_pickup).toEqual({ 'CA-ON-OTTAWA': false, 'CA-QC': false });
    const qc = taxiLicensingFromEnv({ TAXI_RETURN_PICKUP: ' ca-qc ' });
    expect(qc.allow_return_pickup).toEqual({ 'CA-ON-OTTAWA': false, 'CA-QC': true });
    expect(taxiPermitRules(GATINEAU, OTTAWA, qc)!.alternatives).toEqual([['CA-ON-OTTAWA:taxi']]);
    expect(taxiPermitRules(OTTAWA, GATINEAU, qc)!.alternatives).toEqual([]);
  });

  describe('with booked return pickups on for both sides (Mr. Kozah, 2026-12-14)', () => {
    const both = taxiLicensingFromEnv({ TAXI_RETURN_PICKUP: 'CA-QC,CA-ON-OTTAWA' });
    const HULL = { lat: 45.4280, lng: -75.7130 };
    const AYLMER = { lat: 45.3960, lng: -75.8440 };
    const offers = async (pickupChain: string[], dropoffChain: string[], pickup: { lat: number; lng: number }, drivers: DriverState[]) => {
      const rules = taxiPermitRules(pickupChain, dropoffChain, both)!;
      const store = new MemoryDriverStore();
      drivers.forEach((d) => store.upsert(d));
      const ch: OfferChannel & { log: string[] } = { log: [], async offer(id) { this.log.push(id); return 'declined'; } };
      await dispatchTaxi(
        { trip_id: 't', service_type: 'taxi', pickup, required_permits: rules.required, alternative_permits: rules.alternatives },
        { store, eta: new StraightLineEta(), channel: ch },
      );
      return ch.log;
    };

    it('a Quebec taxi never gets an Ottawa-to-Ottawa trip', async () => {
      expect(taxiPermitRules(OTTAWA, OTTAWA, both)).toEqual({ required: ['CA-ON-OTTAWA:taxi'], alternatives: [] });
      expect(await offers(OTTAWA, OTTAWA, PARLIAMENT, [base('gatineau-cab', RIDEAU_CENTRE, ['CA-QC:taxi'])])).toEqual([]);
    });

    it('an Ottawa taxi never gets a Quebec-to-Quebec trip', async () => {
      expect(taxiPermitRules(GATINEAU, GATINEAU, both)).toEqual({ required: ['CA-QC:taxi'], alternatives: [] });
      expect(await offers(GATINEAU, GATINEAU, HULL, [base('ottawa-cab', AYLMER, ['CA-ON-OTTAWA:taxi'])])).toEqual([]);
    });

    it('booked trips back to the driver\'s own side stay open, locals first', async () => {
      expect(await offers(OTTAWA, GATINEAU, PARLIAMENT, [base('gatineau-cab', RIDEAU_CENTRE, ['CA-QC:taxi'])])).toEqual(['gatineau-cab']);
      expect(await offers(GATINEAU, OTTAWA, HULL, [base('ottawa-cab', HULL, ['CA-ON-OTTAWA:taxi']), base('gatineau-cab', { lat: 45.4420, lng: -75.7350 }, ['CA-QC:taxi'])]))
        .toEqual(['gatineau-cab', 'ottawa-cab']);
    });
  });

  it('the return rule never applies to trips that stay on the pickup side', () => {
    const cfg = { ...DEFAULT_TAXI_LICENSING, allow_return_pickup: { 'CA-ON-OTTAWA': true, 'CA-QC': true } };
    expect(taxiPermitRules(OTTAWA, OTTAWA, cfg)!.alternatives).toEqual([]);
  });

  it('parcels only need the pickup province parcel permit, so couriers cross freely', () => {
    expect(parcelPermitRules(OTTAWA)).toEqual({ required: ['CA-ON:parcel'] });
    expect(parcelPermitRules(GATINEAU)).toEqual({ required: ['CA-QC:parcel'] });
  });
});
