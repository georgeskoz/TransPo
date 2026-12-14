/**
 * Who may pick up a taxi passenger where (Ottawa / Gatineau and future borders).
 *
 * TransPo never takes street hails: every taxi trip is booked in the app or by a dispatcher.
 * A taxi picks up on its own licensing side. Across the border it may pick up only a booked
 * trip that ends on its own side (a "return pickup"), and only where `allow_return_pickup`
 * is on for the pickup side (TAXI_RETURN_PICKUP). Local drivers are always offered first.
 *
 * What we found (2026-12-14, not legal advice):
 *  - Quebec: Contrôle routier Québec told CBC (2014) that an Ottawa cab may pick up in Quebec when
 *    the passenger called its dispatch. Pro Taxi says Ottawa and Gatineau companies do this today.
 *    The 2020 Act (T-11.2) has no exemption we could find either way. Ask the CTQ (QUEBEC.md Q16).
 *  - Ottawa: By-law 2016-272 s.1 makes "taxicab service" any trip from a point in Ottawa, and
 *    ss.13-14 need an Ottawa driver licence and plate, with no exception we found for booked
 *    trips by out-of-town taxis. Pro Taxi says Gatineau taxis do it when called. Ask the City by-law office.
 */
export interface TaxiLicensingConfig {
  /** Jurisdiction codes that issue taxi authorizations, e.g. ['CA-ON-OTTAWA', 'CA-QC']. */
  authorities: string[];
  /**
   * Per pickup authority: may a driver licensed by another authority pick up a booked trip here
   * when it ends in that driver's own authority? Off by default; TAXI_RETURN_PICKUP turns it on.
   */
  allow_return_pickup: Record<string, boolean>;
}

export const DEFAULT_TAXI_LICENSING: TaxiLicensingConfig = {
  authorities: ['CA-ON-OTTAWA', 'CA-QC'],
  allow_return_pickup: { 'CA-ON-OTTAWA': false, 'CA-QC': false },
};

/**
 * TAXI_RETURN_PICKUP=CA-QC,CA-ON-OTTAWA : pickup sides where taxis licensed across the border may
 * take booked trips back to their own side. Empty (the default) keeps every taxi on its own side.
 */
export function taxiLicensingFromEnv(env: Record<string, string | undefined> = {}): TaxiLicensingConfig {
  const on = (env.TAXI_RETURN_PICKUP ?? '').split(',').map((s) => s.trim().toUpperCase()).filter(Boolean);
  const allow = Object.fromEntries(DEFAULT_TAXI_LICENSING.authorities.map((a) => [a, on.includes(a)]));
  return { ...DEFAULT_TAXI_LICENSING, allow_return_pickup: allow };
}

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
