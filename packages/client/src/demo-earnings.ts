/** Demo mode: the driver's sample rides, one period of earnings, and a ride in full. */
import type { DriverTripDetail, DriverTripItem, EarningsPeriodName, EarningsReport } from './index';

const iso = (minutesAgo: number) => new Date(Date.now() - minutesAgo * 60_000).toISOString();
const ymd = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

export function demoDriverTrips(): DriverTripItem[] {
  return [
    { id: 'demo-t1', service_type: 'taxi', status: 'completed', ended_at: iso(60), pickup_address: '25 rue Laurier, Gatineau', dropoff_address: '200 Promenade du Portage, Gatineau', distance_m: 4200, tip_cents: 300, payment_method: 'card', card_cents: 1398, cash_cents: 0 },
    { id: 'demo-t2', service_type: 'parcel', status: 'completed', ended_at: iso(120), pickup_address: '120 boul. Saint-Joseph, Gatineau', dropoff_address: '45 rue Eddy, Gatineau', distance_m: 2900, tip_cents: 0, payment_method: 'card', card_cents: 920, cash_cents: 0 },
    { id: 'demo-t3', service_type: 'taxi', status: 'completed', ended_at: iso(180), pickup_address: '1 rue Principale, Aylmer', dropoff_address: '50 rue Montcalm, Gatineau', distance_m: 9600, tip_cents: 0, payment_method: 'cash', card_cents: 0, cash_cents: 1578, cash_due_cents: 1072 },
  ];
}

export function demoEarnings(period: EarningsPeriodName, date?: string): EarningsReport {
  const now = new Date();
  const d = date ? new Date(`${date}T12:00:00`) : now;
  const start = new Date(d.getFullYear(), period === 'year' ? 0 : d.getMonth(), period === 'day' || period === 'week' ? d.getDate() : 1);
  if (period === 'week') start.setDate(start.getDate() - ((start.getDay() + 6) % 7));
  const step = (from: Date, unit: EarningsPeriodName) => {
    const x = new Date(from);
    if (unit === 'year') x.setFullYear(x.getFullYear() + 1); else if (unit === 'month') x.setMonth(x.getMonth() + 1); else x.setDate(x.getDate() + (unit === 'week' ? 7 : 1));
    return x;
  };
  const end = step(start, period);
  const bars: EarningsReport['bars'] = [];
  if (period !== 'day') {
    const sample = [84, 0, 123, 99, 152, 43, 80];
    for (let x = start, i = 0; x < end; x = step(x, period === 'year' ? 'month' : 'day'), i++) {
      const cents = x > now ? 0 : sample[i % 7]! * (period === 'year' ? 2000 : 100);
      bars.push({ from: ymd(x), total_cents: cents, trips: Math.round(cents / 1700) });
    }
  }
  const total = period === 'day' ? 3896 : bars.reduce((n, b) => n + b.total_cents, 0);
  const cash = period === 'day' ? 1578 : Math.round(total * 0.25);
  const cashDue = Math.round((cash * 1072) / 1578);
  const trips = period === 'day' ? 3 : bars.reduce((n, b) => n + b.trips, 0);
  const online = period === 'day' ? 2.5 * 3600 : trips * 2700;
  const customer = Math.round(total * 1.45), fee = Math.round(total * 0.3), tax = Math.round(total * 0.13), other = Math.min(trips * 90, Math.round(total * 0.02));
  return {
    period, from: ymd(start), to: ymd(end), current: end > now, total_cents: total, card_cents: total - cash, cash_cents: cash, invoice_cents: 0, tips_cents: Math.round(total * 0.06),
    services: [
      { service: 'taxi', trips: trips - Math.floor(trips / 3), card_cents: Math.round((total - cash) * 0.6), cash_cents: cash, invoice_cents: 0, tips_cents: Math.round(total * 0.06), distance_m: trips * 4600 },
      { service: 'parcel', trips: Math.floor(trips / 3), card_cents: total - cash - Math.round((total - cash) * 0.6), cash_cents: 0, invoice_cents: 0, tips_cents: 0, distance_m: trips * 1100 },
    ],
    cash: { collected_cents: cash + cashDue, due_cents: cashDue, to_pay_cents: total - cash - cashDue },
    bars, fare_breakdown: { customer_cents: customer, driver_cents: customer - fee - tax - other, fee_cents: fee, tax_cents: tax, other_cents: other },
    stats: { completed: trips, cancelled: 1, not_taken: 2, online_seconds: online, distance_m: trips * 5700, per_hour_cents: online ? Math.round((total * 0.94) / (online / 3600)) : null },
    trips: demoDriverTrips(), trips_cut: false,
  };
}

export function demoTripDetail(id: string): DriverTripDetail {
  const all = demoDriverTrips();
  const t = all.find((x) => x.id === id) ?? all[0]!;
  const min = Math.max(1, all.indexOf(t) * 60 + 60);
  const cash = t.payment_method === 'cash', taxi = t.service_type === 'taxi';
  const fare = taxi ? 1540 : 1290, paid = taxi ? 1874 : 1483, levy = taxi ? 90 : 0, fee = Math.round(fare / 4);
  const lines: DriverTripDetail['earnings']['lines'] = cash ? [
    { code: 'fare', amount_cents: 2215 }, { code: 'platform_fee', amount_cents: -554 }, { code: 'fee_gst', amount_cents: -28 }, { code: 'fee_qst', amount_cents: -55 },
  ] : [
    { code: 'fare', amount_cents: fare }, ...(t.tip_cents ? [{ code: 'tip' as const, amount_cents: t.tip_cents }] : []),
    { code: 'platform_fee', amount_cents: -fee }, { code: 'fee_gst', amount_cents: taxi ? -19 : -16 }, { code: 'fee_qst', amount_cents: taxi ? -38 : -31 },
  ];
  const total = lines.reduce((n, x) => n + x.amount_cents, 0);
  const a = { lat: 45.4275, lng: -75.7135 }, b = { lat: 45.4532, lng: -75.7331 };
  return {
    id: t.id, service_type: t.service_type, status: 'completed', cancelled_by: null, street_hail: false, payment_method: cash ? 'cash' : 'card',
    customer: { name: 'Marie L.', rating: { average: 4.8, count: 12 } },
    pickup: { ...a, address: t.pickup_address }, dropoff: { ...b, address: t.dropoff_address }, stops: [],
    path: [a, { lat: 45.4362, lng: -75.7228 }, { lat: 45.4431, lng: -75.7262 }, b],
    times: { requested_at: iso(min + 21), accepted_at: iso(min + 20), arrived_at: iso(min + 14), started_at: iso(min + 12), completed_at: iso(min), cancelled_at: null },
    distance_m: t.distance_m, wait_seconds: 95, to_pickup_seconds: 360, ride_seconds: 720,
    estimate_cents: 2100, fare_cents: cash ? 2650 : paid,
    earnings: { total_cents: total, lines }, cash: cash ? { collected_cents: 2650, due_cents: 1072 } : null,
    fare_breakdown: cash ? { customer_cents: 2650, driver_cents: 1578, fee_cents: 554, tax_cents: 428, other_cents: 90 }
      : { customer_cents: paid + t.tip_cents, driver_cents: total, fee_cents: fee, tax_cents: paid + t.tip_cents - total - fee - levy, other_cents: levy },
    my_stars: null, can_rate: true, report: null,
  };
}
