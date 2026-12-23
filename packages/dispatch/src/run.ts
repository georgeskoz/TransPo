import type { DriverState, EtaProvider, LatLng, Stop } from './types';

/**
 * A courier's run: several parcels carried at once, picked up and dropped off on the way. This decides
 * which stop comes first.
 */
export interface RunParcel {
  id: string;
  pickup: LatLng;
  dropoff: LatLng;
  picked_up: boolean;
  /** The courier is at this pickup's door: it is finished before anything else. */
  arrived?: boolean;
  express?: boolean;
}

/** Weight of the average drop-off time against the length of the run, so one customer isn't left for last to save a minute. */
const WAIT_WEIGHT = 0.25;

/**
 * Order of the stops left to do (Mr. Kozah, 2026-12-23): the pickup the courier is standing at, then
 * express parcels (collected and dropped off before any other stop, oldest first), then the other
 * parcels in the shortest sensible order, each one collected before it is dropped off.
 * `origin` null: position unknown, the run is ordered from its first stop.
 */
export async function planRun(origin: LatLng | null, parcels: RunParcel[], eta: EtaProvider): Promise<Stop[]> {
  const stopsOf = (p: RunParcel): Stop[] => {
    const mark = p.express ? { express: true } : {};
    const drop: Stop = { ...at(p.dropoff), kind: 'dropoff', parcel_id: p.id, ...mark };
    return p.picked_up ? [drop] : [{ ...at(p.pickup), kind: 'pickup', parcel_id: p.id, ...mark }, drop];
  };
  if (parcels.length <= 1) return parcels.flatMap(stopsOf);

  const here = parcels.find((p) => p.arrived && !p.picked_up);
  const fixed: Stop[] = here ? [stopsOf(here)[0]!] : [];
  for (const p of parcels.filter((x) => x.express)) fixed.push(...stopsOf(p).slice(p === here ? 1 : 0));

  const rest = parcels.filter((p) => !p.express).map((p) => (p === here ? stopsOf(p).slice(1) : stopsOf(p)));
  const free = rest.flat();
  if (free.length <= 1) return [...fixed, ...free];

  // 0 = where the free part starts, 1..n = its stops.
  const start = fixed[fixed.length - 1] ?? origin;
  const points: LatLng[] = [start ?? free[0]!, ...free];
  const m = await eta.matrix(points, points);
  const leg = (a: number, b: number) => (a === 0 && !start ? 0 : m[a]?.[b] ?? Infinity);
  const cost = (order: number[]) => {
    let t = 0, prev = 0, drops = 0, sum = 0;
    for (const i of order) {
      t += leg(prev, i);
      prev = i;
      if (free[i - 1]!.kind === 'dropoff') { drops++; sum += t; }
    }
    return t + WAIT_WEIGHT * (drops ? sum / drops : 0);
  };

  // Cheapest insertion, parcel by parcel, then move one parcel at a time while that helps.
  const groups: number[][] = [];
  let next = 1;
  for (const g of rest) groups.push(g.map(() => next++));
  const insert = (order: number[], g: number[]) => {
    let best: number[] | null = null;
    let bestCost = Infinity;
    for (let i = 0; i <= order.length; i++) {
      for (let j = i; j <= (g.length === 2 ? order.length : i); j++) {
        const o = g.length === 2 ? [...order.slice(0, i), g[0]!, ...order.slice(i, j), g[1]!, ...order.slice(j)] : [...order.slice(0, i), g[0]!, ...order.slice(i)];
        const c = cost(o);
        if (!best || c < bestCost) { best = o; bestCost = c; }
      }
    }
    return best!;
  };
  let order: number[] = [];
  for (const g of groups) order = insert(order, g);
  for (let pass = 0; pass < 10; pass++) {
    const before = cost(order);
    for (const g of groups) {
      const moved = insert(order.filter((x) => !g.includes(x)), g);
      if (cost(moved) < cost(order) - 1) order = moved;
    }
    if (!(cost(order) < before - 1)) break;
  }
  return [...fixed, ...order.map((i) => free[i - 1]!)];
}

/** Room for this parcel, and not already promised to another express one. */
export function canCarry(d: Pick<DriverState, 'load_units' | 'capacity_units' | 'waypoints'>, units: number, express: boolean): boolean {
  return d.load_units + units <= d.capacity_units && !(express && d.waypoints.some((w) => w.express));
}

const at = (p: LatLng): LatLng => ({ lat: p.lat, lng: p.lng });
