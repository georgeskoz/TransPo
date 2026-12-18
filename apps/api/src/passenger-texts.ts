/**
 * Texts to the passenger of a taxi ordered for someone else (Mr. Kozah 2026-12-17). The passenger
 * has no app and no account: they get the booking, then the driver and the car to look for, then
 * "your taxi is here". French first, then English, like the parcel recipient's text.
 */
const firstName = (n: string | null | undefined) => (n ? n.trim().split(/\s+/)[0] ?? null : null);

export function passengerBookedText(p: { orderer: string | null; brand?: string; pickup: string | null; scheduled_for?: Date | string | null; url?: string }) {
  const brand = p.brand || 'TransPo';
  const who = firstName(p.orderer) || brand;
  const at = p.scheduled_for ? new Date(p.scheduled_for) : null;
  const when = (l: 'fr' | 'en') => (at ? ` (${at.toLocaleString(l === 'fr' ? 'fr-CA' : 'en-CA', { timeZone: 'America/Toronto', weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })})` : '');
  const fr = p.pickup ? ` Départ : ${p.pickup}${when('fr')}.` : when('fr');
  const en = p.pickup ? ` Pickup: ${p.pickup}${when('en')}.` : when('en');
  const follow = p.url ? ` Suivi : ${p.url}` : ' Vous recevrez le chauffeur et la voiture par texto.';
  const followEn = p.url ? ` Track: ${p.url}` : ' You will get the driver and car by text.';
  return `${brand} : ${who} a commandé un taxi pour vous.${fr}${follow}\n`
    + `${brand}: ${who} ordered a taxi for you.${en}${followEn}`;
}

export interface PassengerTripInfo {
  status: string;
  passenger_phone?: string | null;
  brand_name?: string | null;
  driver_first_name?: string | null;
  driver_number?: number | null;
  vehicle_make?: string | null; vehicle_model?: string | null; vehicle_colour?: string | null; vehicle_plate?: string | null;
  cancelled_by?: string | null;
}

/** The text for a status change, or null when the passenger needn't hear about it. */
export function passengerStatusText(t: PassengerTripInfo, etaMin?: number | null): string | null {
  const brand = t.brand_name || 'TransPo';
  const car = [t.vehicle_colour, t.vehicle_make, t.vehicle_model].filter(Boolean).join(' ');
  const plate = t.vehicle_plate ? t.vehicle_plate : null;
  const driver = t.driver_first_name || null;
  const num = t.driver_number != null ? ` #${t.driver_number}` : '';
  switch (t.status) {
    case 'matched': {
      const fr = [driver ? `${driver}${num}` : `Taxi${num}`, car || null, plate ? `plaque ${plate}` : null].filter(Boolean).join(', ');
      const en = [driver ? `${driver}${num}` : `Taxi${num}`, car || null, plate ? `plate ${plate}` : null].filter(Boolean).join(', ');
      const etaFr = etaMin ? `, environ ${etaMin} min` : '';
      const etaEn = etaMin ? `, about ${etaMin} min` : '';
      return `${brand} : votre taxi est en route${etaFr} : ${fr}.\n${brand}: your taxi is on the way${etaEn}: ${en}.`;
    }
    case 'arrived':
      return `${brand} : votre taxi est arrivé${plate ? ` (plaque ${plate})` : ''}.\n${brand}: your taxi is here${plate ? ` (plate ${plate})` : ''}.`;
    case 'cancelled':
      return `${brand} : votre taxi a été annulé. Contactez la personne qui l’a commandé.\n${brand}: your taxi was cancelled. Please contact the person who ordered it.`;
    case 'unfulfilled':
      return `${brand} : aucun taxi n’est disponible pour le moment. Contactez la personne qui l’a commandé.\n${brand}: no taxi is available right now. Please contact the person who ordered it.`;
    default:
      return null;
  }
}
