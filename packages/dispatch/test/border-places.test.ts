// Border rules driven by real coordinates through the official city boundaries in @transpo/geo,
// so a boundary mistake (e.g. Aylmer landing in Ottawa) shows up as a wrong licence here.
import { describe, expect, it } from 'vitest';
import { resolveJurisdiction } from '@transpo/geo';
import { MemoryDriverStore, StraightLineEta, dispatchTaxi, parcelPermitRules, taxiPermitRules, type DriverState, type OfferChannel } from '../src/index';

const AYLMER = { lat: 45.3964, lng: -75.8445 };
const HULL = { lat: 45.4296, lng: -75.7166 };
const BYWARD = { lat: 45.4286, lng: -75.6923 };
const DOWNTOWN_OTTAWA = { lat: 45.4218, lng: -75.699 };
const chain = (p: { lat: number; lng: number }) => resolveJurisdiction(p)!.codes;

const driver = (id: string, at: { lat: number; lng: number }, permits: string[]): DriverState => ({
  driver_id: id, ...at, can_drive_taxi: true, can_deliver_parcel: true, active_mode: 'both', permits,
  active_trip_type: 'none', load_units: 0, capacity_units: 6, waypoints: [], acceptance_rate: 0.9,
});
const acceptAll = (): OfferChannel & { log: string[] } => ({ log: [], async offer(id) { this.log.push(id); return 'accepted'; } });

describe('taxi pickup side from real addresses', () => {
  it('Aylmer and Hull pickups need a Quebec taxi licence', () => {
    expect(taxiPermitRules(chain(AYLMER), chain(DOWNTOWN_OTTAWA))!.required).toEqual(['CA-QC:taxi']);
    expect(taxiPermitRules(chain(HULL), chain(BYWARD))!.required).toEqual(['CA-QC:taxi']);
  });

  it('ByWard Market and downtown Ottawa pickups need an Ottawa taxi licence', () => {
    expect(taxiPermitRules(chain(BYWARD), chain(HULL))!.required).toEqual(['CA-ON-OTTAWA:taxi']);
    expect(taxiPermitRules(chain(DOWNTOWN_OTTAWA), chain(AYLMER))!.required).toEqual(['CA-ON-OTTAWA:taxi']);
  });

  it('dispatches an Aylmer pickup to the Gatineau cab, not the Ottawa cab parked closer', async () => {
    const store = new MemoryDriverStore();
    store.upsert(driver('ottawa-cab', { lat: 45.392, lng: -75.835 }, ['CA-ON-OTTAWA:taxi']));
    store.upsert(driver('gatineau-cab', { lat: 45.405, lng: -75.83 }, ['CA-QC:taxi']));
    const rules = taxiPermitRules(chain(AYLMER), chain(DOWNTOWN_OTTAWA))!;
    const ch = acceptAll();
    const out = await dispatchTaxi(
      { trip_id: 't', service_type: 'taxi', pickup: AYLMER, required_permits: rules.required, alternative_permits: rules.alternatives },
      { store, eta: new StraightLineEta(), channel: ch },
    );
    expect(out.status).toBe('matched');
    expect(ch.log).toEqual(['gatineau-cab']);
  });

  it('dispatches a ByWard Market pickup only to Ottawa-licensed cabs', async () => {
    const store = new MemoryDriverStore();
    store.upsert(driver('gatineau-cab', { lat: 45.4295, lng: -75.6925 }, ['CA-QC:taxi']));
    const rules = taxiPermitRules(chain(BYWARD), chain(HULL))!;
    const out = await dispatchTaxi(
      { trip_id: 't', service_type: 'taxi', pickup: BYWARD, required_permits: rules.required, alternative_permits: rules.alternatives },
      { store, eta: new StraightLineEta(), channel: acceptAll() },
    );
    expect(out.status).toBe('no_drivers_nearby');
  });

  it('couriers need the pickup province parcel permit', () => {
    expect(parcelPermitRules(chain(AYLMER))).toEqual({ required: ['CA-QC:parcel'] });
    expect(parcelPermitRules(chain(BYWARD))).toEqual({ required: ['CA-ON:parcel'] });
  });
});
