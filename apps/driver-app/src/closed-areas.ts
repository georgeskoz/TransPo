import { useEffect, useState } from 'react';
import { resolveJurisdiction, type LatLng } from '@transpo/geo';
import type { TransPoClient } from '@transpo/client';

/**
 * Places where taxi pickups are switched off (API TAXI_CLOSED_AREAS, today CA-ON-OTTAWA).
 * Ottawa stays closed until the API says otherwise, so a driver offline or on an old server
 * can't run the Ottawa meter by mistake. Empty TAXI_CLOSED_AREAS on the API to reopen Ottawa.
 */
const DEFAULT_CLOSED = ['CA-ON-OTTAWA'];

export function useTaxiClosedAreas(api: TransPoClient): string[] {
  const [closed, setClosed] = useState<string[]>(DEFAULT_CLOSED);
  useEffect(() => {
    let gone = false;
    api.taxiClosedAreas().then((r) => { if (!gone) setClosed(r.closed); }).catch(() => undefined);
    return () => { gone = true; };
  }, [api]);
  return closed;
}

/** Is this position inside a place closed to taxis? */
export function inClosedArea(p: LatLng | null | undefined, closed: string[]): boolean {
  if (!p || closed.length === 0) return false;
  return !!resolveJurisdiction(p)?.codes.some((c) => closed.includes(c));
}

/** The Ottawa tariff is offered only while Ottawa (or all of Ontario) is open. */
export const ottawaClosed = (closed: string[]) => closed.includes('CA-ON-OTTAWA') || closed.includes('CA-ON');
