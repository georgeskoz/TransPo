/**
 * Who may pick up a taxi passenger where (Ottawa / Gatineau and future borders).
 *
 * Verified (2026-12-07):
 *  - Ottawa By-law 2016-272 s.1: "taxicab service" is transport "from a point in the City of
 *    Ottawa to any point within or beyond" it, and needs an Ottawa licence. So a Gatineau taxi
 *    may drop off in Ottawa but not pick up there, whatever the destination.
 *  - Quebec: taxi work needs a SAAQ-qualified driver; the province is the licensing level.
 * Not verified: any Quebec exemption letting an Ontario driver bring a passenger back from
 * Quebec. Keep `allow_return_pickup` off until a lawyer or the CTQ confirms it.
 */
export interface TaxiLicensingConfig {
  /** Jurisdiction codes that issue taxi authorizations, e.g. ['CA-ON-OTTAWA', 'CA-QC']. */
  authorities: string[];
  /**
   * Per pickup authority: may a driver licensed by another authority pick up here when the
   * trip ends in that driver's own authority? Off unless confirmed with the regulator.
   */
  allow_return_pickup: Record<string, boolean>;
}

export const DEFAULT_TAXI_LICENSING: TaxiLicensingConfig = {
  authorities: ['CA-ON-OTTAWA', 'CA-QC'],
  allow_return_pickup: { 'CA-ON-OTTAWA': false, 'CA-QC': false },
};

/** The authority licensing taxis for a jurisdiction chain (most specific code first). */
export function taxiAuthority(chain: string[], cfg: TaxiLicensingConfig = DEFAULT_TAXI_LICENSING): string | null {
  return chain.find((c) => cfg.authorities.includes(c)) ?? null;
}

/**
 * Permits a taxi driver needs for a trip. `required` comes from the pickup authority;
 * `alternatives` only lists the drop-off authority when that pickup authority allows return
 * pickups. Local drivers rank first either way (see alternative_permit_penalty_sec).
 */
export function taxiPermitRules(
  pickupChain: string[], dropoffChain: string[], cfg: TaxiLicensingConfig = DEFAULT_TAXI_LICENSING,
): { required: string[]; alternatives: string[][] } | null {
  const pickup = taxiAuthority(pickupChain, cfg);
  if (!pickup) return null; // no taxi service configured here
  const dropoff = taxiAuthority(dropoffChain, cfg);
  const alternatives = dropoff && dropoff !== pickup && cfg.allow_return_pickup[pickup] ? [[`${dropoff}:taxi`]] : [];
  return { required: [`${pickup}:taxi`], alternatives };
}

/** Parcels: no taxi licence involved; the courier needs the pickup province's parcel permit. */
export function parcelPermitRules(pickupChain: string[]): { required: string[] } {
  const province = pickupChain.find((c) => /^[A-Z]{2}-[A-Z]{2}$/.test(c));
  return { required: province ? [`${province}:parcel`] : [] };
}
