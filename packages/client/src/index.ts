/**
 * Typed client for the TransPo API, shared by the rider app, driver app and admin portal.
 * When no API URL is configured, the client runs in demo mode: quotes are computed locally
 * with the real pricing engine and the seed tariffs, so the apps can be tried without a server.
 */
import { quote as priceQuote, expressSurcharge, DEFAULT_EXPRESS_RATE, mergeTaxRules, meterEstimateRange, meterHoldCents, parcelTier, selectTariff, presets, type Quote, type TariffProfile, type TaxRules } from '@transpo/pricing';
import type { driverStatement, LedgerEntry, reconcile, SummaryRow, TaxAmounts, TaxLine } from '@transpo/pricing';
import type { OnboardingSchema, FieldError, SubmissionValue } from '@transpo/onboarding';
import { GAZETTEER, haversineM, inCanadaBox, resolveJurisdiction, type GeoPlace, type LatLng } from '@transpo/geo';

export type { Quote } from '@transpo/pricing';
export { lineLabel, LINE_LABELS, maxBoxes } from '@transpo/pricing';
export type { OnboardingSchema, Field, FieldError, SubmissionValue } from '@transpo/onboarding';
export * from './i18n';
export * from './errors';
export * from './format';
export * from './live';
export * from './legal';
export * from './inspection';
import { DemoInspection, type AdminInspectionList, type DriverInspections, type InspectionForm, type InspectionRecord, type InspectionSigned, type InspectionSubmission } from './inspection';
export * from './cancel-reasons';
export * from './go-offline';
export * from './pets';
import type { PetSize } from './pets';
export * from './driver-profile';
import { connectLive, type LiveConnection, type LiveHandlers, type LiveTrip, type LocationFix } from './live';
import { DemoLive, demoLabel } from './demo-live';
import { demoDriverTrips, demoEarnings, demoTripDetail } from './demo-earnings';
import { driverCancelEndsTrip, type CancelReason, type DriverCancelReason, type RiderCancelReason } from './cancel-reasons';

export type { LatLng } from '@transpo/geo';
export { createGeoProvider, type GeoPlace as GeoResult, type Suggestion as GeoSuggestion } from '@transpo/geo';

/** A trip end with its resolved jurisdiction (most specific code first). */
export interface Place extends LatLng {
  label: string;
  address?: string;
  /** Null outside the municipalities the app knows; the API resolves the rest. */
  side: 'QC' | 'ON' | null;
  /** '' when unknown. */
  city: string;
  jurisdiction: string[];
}

/** Attaches the jurisdiction, when known, to a searched or tapped place; null outside Canada. */
export function toPlace(p: GeoPlace): Place | null {
  const j = resolveJurisdiction(p);
  if (!j && !inCanadaBox(p)) return null;
  return { label: p.label, address: p.address, lat: p.lat, lng: p.lng, side: j?.side ?? null, city: j?.city ?? '', jurisdiction: j?.codes ?? [] };
}

export type ServiceType = 'taxi' | 'parcel';
export type DriverMode = 'offline' | 'taxi' | 'parcel' | 'both';
export type ParcelSize = 'small' | 'medium' | 'large';

export interface QuoteRequest {
  service_type: ServiceType;
  /** Taxi trips are always metered ('taxi'); the API ignores 'ptc' for them. */
  operator_type?: 'taxi' | 'ptc';
  pickup: LatLng;
  dropoff: LatLng;
  /** Taxi stops between pickup and drop-off, in order (the market's limit: Brand.max_stops). */
  stops?: (LatLng & { address?: string })[];
  requested_at?: string;
  conditions?: string[];
  tip_rate?: number;
  /** Parcels: size and weight set the price tier. */
  parcel?: { size: ParcelSize; weight_kg: number; is_express?: boolean };
}

/** How a trip is priced: taxis pay the meter (the quote is an estimate), parcels the upfront price. */
export type TripPricing =
  | { basis: 'meter'; range: { low_cents: number; high_cents: number }; hold_cents: number }
  | { basis: 'upfront'; hold_cents: number };

/** Tier a parcel is priced at: weight can move it up from the size the sender picked. */
export interface ParcelTierInfo { tier: ParcelSize; heavy: boolean; upgraded: boolean }

/**
 * What riders see at the top of the app, on receipts and in texts: the market's brand. In Quebec
 * that is Pro Taxi, with "Propulsé par TransPo / Powered by TransPo" under it; elsewhere TransPo.
 */
export interface Brand {
  market: string;
  name: string;
  tagline_fr: string | null;
  tagline_en: string | null;
  powered_by: boolean;
  /** null = draw the initials. */
  logo_url: string | null;
  color: string | null;
  powered_by_fr: string | null;
  powered_by_en: string | null;
  /** Legal name of the taxi operator here (null = TransPo). */
  operator_name: string | null;
  /** Legal name of the delivery operator here (null = TransPo). */
  parcel_operator_name?: string | null;
  /** How many stops a taxi rider may add in this market (0 = off; default 3). */
  max_stops?: number;
  /** How many taxis a rider may order at once in this market (1 = off; default 3). */
  max_taxis?: number;
}

/** Brands used in demo mode (no API), mirroring the database seed. */
export const DEMO_BRANDS: Record<'QC' | 'default', Brand> = {
  QC: {
    market: 'CA-QC', name: 'Pro Taxi', tagline_fr: 'Le taxi de Gatineau', tagline_en: 'Gatineau\'s taxi', powered_by: true,
    logo_url: null, color: '#F2B705', powered_by_fr: 'Propulsé par TransPo', powered_by_en: 'Powered by TransPo', operator_name: 'Pro Taxi',
  },
  default: {
    market: 'default', name: 'TransPo', tagline_fr: 'Taxi et livraison sur demande', tagline_en: 'Taxis and deliveries on demand', powered_by: false,
    logo_url: null, color: null, powered_by_fr: null, powered_by_en: null, operator_name: null,
  },
};

/** The demo brand for a market code ('CA-QC', 'CA-QC-GATINEAU'...) or a point. */
export function demoBrand(where: { market?: string } | LatLng): Brand {
  const qc = 'market' in where ? !!where.market?.startsWith('CA-QC') : resolveJurisdiction(where as LatLng)?.side === 'QC';
  return qc ? DEMO_BRANDS.QC : DEMO_BRANDS.default;
}

export interface QuoteResponse {
  /** The brand of the pickup's market (Pro Taxi in Quebec). */
  brand?: Brand;
  jurisdiction: string[];
  route: { distance_m: number; duration_s: number };
  /** Taxi: an estimate of the meter. Parcel: the price. */
  estimate: Quote;
  pricing: TripPricing;
  parcel_tier?: ParcelTierInfo;
  /** Taxi: the market's out-of-city dispatch charge, added if the driver comes from another city. Absent = none. */
  out_of_city_charge_cents?: number;
  /** Booking for later (asked with scheduled_for or arrive_by): the pickup time and whether it can be booked. */
  schedule?: ScheduleQuote;
}

/** Pickup time for a booked ride. From "arrive by": arrival - trip time - margin, rounded down to 5 min. */
export interface ScheduleQuote {
  pickup_at: string; arrive_by: string | null; trip_min: number; buffer_min: number | null;
  /** When drivers start getting the offer (an hour before by default). */
  offers_at: string; min_ahead_min: number; max_days: number;
  error: 'scheduled_too_soon' | 'scheduled_too_far' | null;
}

export interface SchedulingSettings { lead_min: number; min_ahead_min: number; max_days: number; reminder_min: number; arrive_buffer_min: number }

/** A booked ride in the admin "Scheduled rides" page. */
export interface AdminScheduledTrip {
  id: string; status: TripStatusName; scheduled_for: string; dispatch_at: string | null; dispatched_at: string | null; reminded_at: string | null;
  requested_at: string; passengers: number | null; pickup_address: string | null; dropoff_address: string | null; total_cents: number;
  rider_id: string; rider_name: string | null; rider_phone: string | null; driver_id: string | null; driver_name: string | null;
  preassigned_driver_id: string | null; preassigned_driver_name: string | null; booked_by_name: string | null; market: string;
}

/** PIN: hand it over. Photo: leave at the door. pin_or_photo: PIN if someone answers, photo otherwise. */
export type ProofRequired = 'pin' | 'photo' | 'pin_or_photo';

export type ParcelPlace = 'house' | 'apartment' | 'office' | 'hotel' | 'other';
/** curb: outside, at the vehicle. door: at the door. leave: left at the door (drop-off only). */
export type ParcelSpot = 'curb' | 'door' | 'leave';
/** One end of a delivery: what kind of place, the apartment / suite / room, and where the hand-over happens. */
export interface ParcelStopDetails { place?: ParcelPlace; unit?: string; spot?: ParcelSpot }

export interface ParcelDetails {
  size: ParcelSize;
  /** All the boxes together. */
  weight_kg: number;
  /** Boxes in this delivery, each of `size` (default 1; at most maxBoxes(size)). */
  boxes?: number;
  recipient_name: string;
  recipient_phone: string;
  pickup_instructions?: string;
  dropoff_instructions?: string;
  /** Who hands the package to the courier, and where. Someone else than the customer gets a text. */
  pickup_details?: ParcelStopDetails & { spot: 'curb' | 'door'; contact_name: string; contact_phone: string };
  dropoff_details?: ParcelStopDetails;
  /** What is inside, with `declared`: nothing in it is prohibited. */
  contents?: string;
  declared?: true;
  /** @deprecated use dropoff_instructions. */
  instructions?: string;
  is_express?: boolean;
  proof_required?: ProofRequired;
  /** Text the recipient the tracking link and PIN (default true). */
  notify_recipient?: boolean;
}

/** GET /v1/track/:token, the public tracking page. */
export interface TrackingView {
  /** The market's name on the page (Pro Taxi in Quebec). Older servers leave it out. */
  brand?: { name: string; logo_url: string | null; color: string | null; powered_by_fr: string | null; powered_by_en: string | null };
  status: 'finding_courier' | 'courier_assigned' | 'on_the_way' | 'delivered' | 'cancelled' | 'not_delivered';
  trip_status: Trip['status'];
  parcel: { size: ParcelSize; is_express: boolean };
  sender_first_name: string | null;
  recipient_first_name: string | null;
  dropoff_address: string | null;
  dropoff: LatLng;
  /** Only once the parcel is on its way. */
  courier_location: LatLng | null;
  eta_sec: number | null;
  /** Other customers' stops the courier makes before this one. */
  stops_before?: number;
  proof_method: 'pin' | 'photo' | null;
  needs_pin: boolean;
  timeline: { requested_at: string; picked_up_at: string | null; delivered_at: string | null; cancelled_at: string | null };
}

/** Pickup and drop-off confirmations of a parcel. Available once it is picked up; drop-off fields are null until then. */
export interface DeliveryProof {
  method: 'pin' | 'photo' | null;
  delivered_at: string | null;
  picked_up_at: string | null;
  /** Short-lived; resolve with absoluteUrl(). */
  photo_url: string | null;
  photo_expires_at: string | null;
  /** Photo the courier took in front of the sender. */
  pickup_photo_url?: string | null;
}

/** What the driver app needs to run a trip's meter exactly as the API will price it. */
export interface TripMeterRates {
  trip_id: string;
  /** The tariff booked. */
  tariff: TariffProfile;
  /** Every period of that tariff (e.g. CTQ day and night): the meter switches rates when the clock crosses into the next. */
  tariffs?: TariffProfile[];
  time_zone?: string;
  tax_rules: TaxRules;
  operator_type: 'taxi' | 'ptc';
  conditions: string[];
  tip_cents: number;
  started_at: string | null;
}

export interface PickupRulesSettings { delay_warn_min: number; delay_alert_min: number; no_show_wait_min: number; /** Stops a taxi rider may add (0-5, default 3). */ max_stops?: number; /** Taxis in one order (1-5, default 3; 1 = off). */ max_taxis?: number }

export interface RiderBusinessAccount { id: string; name: string; require_reference: boolean }
export interface BusinessAccountInput {
  name: string; billing_email: string; billing_address?: string | null; gst_number?: string | null; qst_number?: string | null;
  monthly_limit_cents?: number | null; require_reference?: boolean; active?: boolean; notes?: string | null;
}
export interface AdminBusinessAccount extends BusinessAccountInput {
  id: string; require_reference: boolean; active: boolean; created_at: string; members?: number; month_spent_cents: number;
}
export interface BusinessMember { user_id: string; full_name: string | null; phone: string | null; email: string | null; created_at: string }
export interface BusinessInvoiceLine {
  trip_id: string; completed_at: string; reference: string | null; passenger: string | null; booked_by: string | null;
  pickup_address: string | null; dropoff_address: string | null; service_type: string;
  fare_cents: number; fees_cents: number; gst_cents: number; qst_cents: number; hst_cents: number; total_cents: number;
}
export interface BusinessInvoice {
  account: { id: string; name: string; billing_email: string; billing_address: string | null; gst_number: string | null; qst_number: string | null };
  month: string; lines: BusinessInvoiceLine[];
  totals: { rides: number; fare_cents: number; fees_cents: number; gst_cents: number; qst_cents: number; hst_cents: number; total_cents: number; driver_share_cents: number };
}

/** A promo code as the admin portal makes it. value: percent (1-100) or cents. */
export interface PromoInput {
  /** Left out: the server picks a random unique code (single-use unless max_uses says otherwise). */
  code?: string; description?: string | null; kind: 'percent' | 'amount'; value: number; max_discount_cents?: number | null;
  service_type?: 'taxi' | 'parcel' | null; starts_at?: string | null; ends_at?: string | null; max_uses?: number | null;
  per_rider_limit?: number; active?: boolean;
}
/** A promo code in the admin list: uses so far and the total given (completed rides). */
export interface AdminPromo extends Required<Omit<PromoInput, 'description'>> {
  id: string; description: string | null; created_at: string; uses: number; given_cents: number;
}
/** Many random unique codes with one discount (e.g. 500 single-use codes to email one per person). */
export interface PromoBatchInput extends Omit<PromoInput, 'code' | 'active'> {
  name: string; count: number; prefix?: string;
}
/** A batch in the admin list: the shared discount, how many codes were used, the total given. */
export interface AdminPromoBatch {
  id: string; name: string; prefix: string | null; size: number; created_at: string;
  description: string | null; kind: 'percent' | 'amount'; value: number; max_discount_cents: number | null;
  service_type: 'taxi' | 'parcel' | null; starts_at: string | null; ends_at: string | null; max_uses: number | null; per_rider_limit: number;
  active: boolean; used_codes: number; given_cents: number;
}

/** A promo code as the rider sees it (POST /v1/promos/check). */
export interface PromoInfo {
  code: string; description: string | null; kind: 'percent' | 'amount'; value: number; max_discount_cents: number | null;
  service_type: 'taxi' | 'parcel' | null; ends_at: string | null;
  /** About how much off this estimate (never more than TransPo's fee); null without an estimate. */
  estimated_discount_cents: number | null;
}

export interface TripRequest extends QuoteRequest {
  /** Book for later: the pickup time, or arrive_by (the pickup is worked out from the trip time). */
  scheduled_for?: string;
  arrive_by?: string;
  /** Taxi party size: 5 or more is matched only with vehicles that have the seats (same fare). */
  passengers?: number;
  /** Several taxis for the same trip (up to Brand.max_taxis); each one is its own trip. */
  taxis?: number;
  /** Ordered for someone else: who rides in each taxi (index 0 = taxi 1; null = the person ordering). */
  passenger_contacts?: ({ name: string; phone: string } | null)[];
  /** One per Confirm press: the same press sent twice gives back the same trips (double-tap guard). */
  client_ref?: string;
  /** The rider confirmed ordering the same ride again (otherwise 409 duplicate_order). */
  allow_duplicate?: boolean;
  /** Bill to a company account (businessAccounts()): monthly invoice, no card at booking. */
  bill_to?: { business_id: string; reference?: string };
  /** Taxi: 'cash' = pay the driver at the end (no saved card, no hold, no in-app tip). Default: card. */
  payment_method?: 'card' | 'cash';
  /** Taxi: a note for the driver ("door 3", "I have a big suitcase"), shown on the offer and the trip. */
  rider_note?: string;
  /** Taxi options: offered only to drivers who accept them (same fare). */
  has_pet?: boolean;
  extra_cargo?: boolean;
  /** With has_pet: its size (drivers choose the largest they take) and what it is ("cat in a carrier"). */
  pet_size?: PetSize;
  pet_note?: string;
  /** Promo code (checkPromo first): the discount comes off the charge at the end of a ride paid in the app. */
  promo_code?: string;
  /** Shown to the driver on the offer. */
  pickup_address?: string;
  dropoff_address?: string;
  parcel?: ParcelDetails;
}

export interface Trip {
  id: string;
  service_type: ServiceType;
  status: 'requested' | 'matched' | 'arrived' | 'in_progress' | 'picked_up' | 'completed' | 'cancelled' | 'unfulfilled';
  total_cents: number;
  pickup_address?: string;
  dropoff_address?: string;
  requested_at: string;
  /** Parcels only: PIN the recipient gives the courier. Returned once at creation (not for photo-only). */
  delivery_pin?: string;
  /** Parcels only: public link to share with the recipient. */
  tracking_url?: string;
  tracking_token?: string;
  /** label_code: the customer writes it on every box. */
  parcel?: ParcelTierInfo & { size: ParcelSize; proof_required: ProofRequired; boxes?: number; label_code?: string };
  /** The price as booked (demand pricing can move between quote and booking). */
  estimate?: Quote;
  /** The hold on the rider's card. requires_action: finish 3-D Secure with client_secret, then confirmTripPayment. */
  payment?: TripPayment;
  /** Booked ride: pickup time, arrival asked for, and when drivers start getting the offer. */
  scheduled_for?: string | null;
  arrive_by?: string | null;
  dispatch_at?: string | null;
  /** Several taxis in one order: this taxi's number and the order's other taxis (taxi 1 first). */
  group_id?: string | null;
  group_seq?: number | null;
  group?: { id: string; size: number; trips: Trip[] };
  /** Ordered for someone else: who rides. */
  passenger_name?: string | null;
  passenger_phone?: string | null;
  /** The same Confirm press arrived twice: these are the trips the first one booked. */
  duplicate?: boolean;
}

export interface TripPayment {
  status: 'requires_action' | 'authorized' | 'captured' | 'cancelled' | 'failed';
  amount_cents: number;
  client_secret?: string;
  failure_code?: string;
  /** The Stripe account holding the payment ('parcel' = the separate deliveries account). */
  stripe_account?: StripeAccountKey;
  /** With requires_action: the publishable key to run 3-D Secure with (the payment's own account). */
  publishable_key?: string | null;
}

/**
 * Which Stripe account: 'taxi' is the main one (rides, and deliveries too when there is only one);
 * 'parcel' is the separate deliveries account.
 */
export type StripeAccountKey = 'taxi' | 'parcel';
export interface PaymentAccount {
  key: StripeAccountKey;
  /** The services paid through it. */
  services: ServiceType[];
  provider: 'stripe' | 'fake';
  publishable_key: string | null;
  /** Who owns it (company name), when the server sets one. */
  label: string | null;
  /** Apple Pay is set up for this account (older servers leave it out). */
  apple_pay?: boolean;
}

export interface PaymentsConfig {
  enabled: boolean; provider: 'stripe' | 'fake' | null; publishable_key: string | null;
  /** One per Stripe account. Two when rides and deliveries are paid through separate accounts. */
  accounts?: PaymentAccount[];
}

/** Staff view of a Stripe account (admin Paramètres). Never holds a key. */
export interface StaffPaymentAccount {
  key: StripeAccountKey; services: ServiceType[]; provider: 'stripe' | 'fake'; label: string | null;
  mode: 'test' | 'live' | 'fake'; publishable_key_set: boolean;
  stripe_account_id: string | null; stripe_name: string | null; stripe_email: string | null;
  webhook_secret_set: boolean | null; connect_webhook_secret_set: boolean | null;
  /** Stripe could not be reached with this key. */
  error: string | null;
}

export interface SavedCard { id: string; brand: string; last4: string; exp_month: number; exp_year: number; is_default: boolean; wallet?: 'apple_pay' | 'google_pay' | null }

/** What the card form needs (Stripe PaymentSheet in setup mode). */
export interface CardSetup {
  provider: 'stripe' | 'fake';
  publishable_key: string | null;
  stripe_account?: StripeAccountKey;
  /** Set when Apple Pay is on for this account. */
  apple_pay_merchant_id?: string | null;
  customer_id: string;
  setup_intent_client_secret: string;
  customer_session_client_secret: string | null;
}

/** Taxi drop-off: how the rider paid. Cash releases the card hold; collected_cents = what the driver took. */
export interface DropoffPayment { method: 'card' | 'cash'; collected_cents?: number }

/** A meter pause, epoch ms (to = null while it lasts). */
export interface MeterPauseSpan { from: number; to: number | null }

/** A street hail's payment, for the driver's end-of-ride screen. */
export interface StreetHailPayment {
  trip_id: string;
  status: 'in_progress' | 'awaiting_payment' | 'paid_card' | 'paid_cash';
  charged_cents: number | null;
  tip_cents: number;
  cash_collected_cents: number | null;
  /** Card, Apple Pay and Google Pay can be taken (Stripe configured). */
  card_available: boolean;
  /** The pay page; after payment it shows the receipt. */
  pay_url: string;
  /** QR code of pay_url, as a PNG data URL. */
  qr_png: string;
  receipt_url?: string;
  /** What the server can send itself (missing from older servers). */
  receipt_channels?: { email: boolean; sms: boolean };
  /** The passenger's last card attempt was declined. */
  last_attempt?: 'declined';
}

export interface ReceiptLine { code: string; label: string; label_fr?: string; label_en?: string; amount_cents: number }

/** Revenu Québec mandatory-billing mentions on a Quebec ride's invoice. */
export interface QcInvoice {
  pricing_type: 'taximeter' | 'application' | 'odometer' | 'regulated_fixed';
  pricing_type_label: string;
  pricing_type_short: string;
  tax_mention: string;
  payment_mention: string;
  document_label: string;
}
export interface QcTransaction {
  sev_number: number;
  device_id: string;
  recorded_at: string;
  status: 'pending' | 'transmitted' | 'failed';
  simulated: boolean;
  rq_transaction_id: string | null;
  rq_processed_at: string | null;
  /** "PROBLÈME DE COMMUNICATION" (not sent yet) or the simulation notice; null once Revenu Québec has it. */
  notice: string | null;
  qr_url: string | null;
  /** PNG data URL of the QR code. */
  qr_png: string | null;
  online_link_label: string;
}

export interface Receipt {
  receipt_number: number;
  /** Name at the top (Pro Taxi in Quebec), with "Powered by TransPo" under it. */
  brand?: { name: string; logo_url: string | null; color: string | null; powered_by_fr: string | null; powered_by_en: string | null };
  /** The company running the ride or delivery, under its legal name (with address and GST/QST numbers), when printed. */
  operator?: {
    name: string; legal_name?: string; address?: string | null; gst_hst_number?: string | null; qst_number?: string | null;
    ctq_number: string | null; neq: string | null;
  } | null;
  issued_at: string;
  trip_id: string;
  service_type: ServiceType;
  pickup_address: string | null;
  dropoff_address: string | null;
  completed_at: string | null;
  lines: ReceiptLine[];
  total_cents: number;
  /** Taxi: the estimate at booking. Parcel: the upfront price. */
  estimate_total_cents: number;
  /** 'meter': taxi charged on the meter; 'upfront': parcel; 'estimate': taxi with no meter reading. */
  fare_basis: 'meter' | 'upfront' | 'estimate';
  meter: { distance_m: number; wait_seconds: number } | null;
  /** 'fr' for Quebec receipts (French first). */
  primary_language?: 'fr' | null;
  subtotal_cents?: number;
  tax_remitter?: 'driver' | 'platform' | 'agent';
  qc_invoice?: QcInvoice | null;
  qc_transaction?: QcTransaction | null;
  supplier: { name: string | null; gst_hst_number: string | null; qst_number: string | null };
  platform: { name: string; gst_hst_number: string | null; qst_number: string | null };
  tip_after_trip_cents: number;
  refunds: { amount_cents: number; reason: string; status: string; created_at: string }[];
  net_paid_cents: number;
  /** The fare was charged in the app (card, Apple Pay, Google Pay). false: paid to the driver (cash). */
  paid_in_app?: boolean;
  /** 'cash' = paid to the driver at drop-off. */
  payment_method?: 'card' | 'cash' | null;
  /** A tip can still be added (paid in the app, no tip yet). */
  tip_allowed?: boolean;
}

export interface DriverReadiness {
  ready: boolean;
  checks: { approved: boolean; online: boolean; taxi_approved: boolean; inspection: boolean; permits: boolean; connected: boolean; gps: boolean };
  seen_sec_ago: number | null;
}

export interface DriverVehicle {
  id: string; owner_name: string; owner_contact: string | null; owner_identifier: string | null; registration_record_number: string | null;
  plate: string; vin: string; make: string; model: string; model_year: number; colour?: string | null; odometer_km: number | null;
  category: 'sedan' | 'adapted' | 'accessible' | 'limousine'; has_taximeter: boolean; has_domelight: boolean;
  engine_type: 'electric' | 'plug_in_hybrid' | 'hybrid' | 'gasoline' | 'diesel' | 'other'; low_emission: boolean;
  status: 'pending' | 'registered' | 'struck_off'; registered_at: string | null; struck_off_at: string | null;
}
export interface VehicleInput {
  owner_name: string; owner_contact?: string; owner_identifier?: string; registration_record_number?: string;
  plate: string; vin: string; make: string; model: string; model_year: number; odometer_km?: number;
  category?: DriverVehicle['category']; has_taximeter?: boolean; has_domelight?: boolean; engine_type: DriverVehicle['engine_type'];
  licence_file_number?: string;
}
export type QuebecReportKind = 'ctq-trips' | 'trip-register' | 'adapted-requests' | 'vehicles' | 'drivers' | 'driver-tax' | 'redevance';
export interface QuebecReport { title: string; period?: string; columns: string[]; rows: (string | number)[][]; warnings: string[]; totals?: Record<string, string | number> }
export interface QuebecBillingStatus {
  recorder: string; certified: boolean; rides_enabled: boolean; device_id: string;
  transmitted: number; simulated: number; waiting: number; overdue: number;
  waiting_list: { id: string; sev_number: number; trip_id: string; kind: string; status: string; attempts: number; last_error: string | null; created_at: string; transmit_by: string; total_cents: number }[];
}

export interface FeeRule { rate: number; flat_cents: number }
/**
 * Who remits the GST/QST (or HST) on fares.
 *  'driver'   the tax is paid out to the driver with their fare; the driver remits it.
 *  'agent'    TransPo collects it and remits it to Revenu Québec for the driver (driver stays the supplier).
 *  'platform' TransPo is the supplier and remits it as its own sale.
 */
export type TaxRemitterMode = 'driver' | 'agent' | 'platform';
export interface MarketBrandSettings { name: string; tagline_fr: string | null; tagline_en: string | null; powered_by: boolean; logo_url: string | null; color: string | null }
export interface OperatorSettings {
  code: string; legal_name: string; display_name: string; gst_hst_number: string | null; qst_number: string | null; neq: string | null; ctq_number: string | null;
  address?: string | null; logo_url?: string | null;
  /** What it runs: 'taxi', 'parcel' (deliveries) or both. */
  services?: ServiceType[];
}
/** An operator in the portal list, with the markets where it runs taxis and/or deliveries. */
export interface AdminOperator extends OperatorSettings {
  services: ServiceType[];
  markets: { market: string; name: string; taxi: boolean; parcel: boolean }[];
}
export interface AdminOperators {
  operators: AdminOperator[];
  /** Each market and the codes of its taxi and delivery operators (null = TransPo). */
  markets: { market: string; name: string; taxi: string | null; parcel: string | null }[];
}
/** Add or change an operator. markets: where it runs its services (it replaces the operator there). */
export type OperatorInput = Omit<OperatorSettings, 'code' | 'services'> & { services: ServiceType[]; markets?: string[]; reason?: string };
export interface AdminMarket {
  id: string; market: string; jurisdiction_name: string; version: number; effective_from: string; created_at?: string;
  brand: MarketBrandSettings;
  platform_fee: { taxi: FeeRule; parcel: FeeRule; placeholder: boolean };
  receipt: { show_operator: boolean };
  /** remitter = set in the portal (null = environment default); in_force = what applies now. */
  tax: { remitter: TaxRemitterMode | null; default_remitter: TaxRemitterMode; in_force: TaxRemitterMode };
  /** Express parcel surcharge, fraction of the pre-tax delivery price (0.3 = 30 %). */
  parcel: { express_rate: number };
  /** Daily vehicle inspection before taxi rides (Pro Taxi): required or not, hours a certification is valid. */
  inspection?: { required: boolean; valid_hours: number };
  /** Rider push "your driver is nearby": sent once when the driver is this many metres from the pickup. */
  rider_alerts?: { nearby_m: number };
  /** Live dispatch: seconds each driver has to accept before the next closest gets it; taxi trip chaining near a drop-off. */
  dispatch?: DispatchSettings;
  /** Late driver (two levels, minutes after acceptance) and the no-show wait after "Arrived". */
  pickup_rules?: PickupRulesSettings;
  scheduling?: SchedulingSettings;
  /** Drivers in this market with their own GST/QST mode. */
  driver_tax_exceptions: number;
  /** Taxi operator. */
  operator: OperatorSettings | null;
  /** Delivery operator. */
  parcel_operator?: OperatorSettings | null;
}
export interface AdminMarkets {
  markets: AdminMarket[];
  default_fee_rate: number;
  tax_defaults: { quebec: TaxRemitterMode; other: TaxRemitterMode };
  available_jurisdictions: { code: string; name: string; level: string }[];
}
export interface MarketPatch {
  platform_fee?: { taxi: FeeRule; parcel: FeeRule };
  brand?: MarketBrandSettings;
  receipt?: { show_operator: boolean };
  tax?: { remitter: TaxRemitterMode | null };
  parcel?: { express_rate: number };
  inspection?: { required: boolean; valid_hours: number };
  rider_alerts?: { nearby_m: number };
  dispatch?: Partial<DispatchSettings>;
  pickup_rules?: PickupRulesSettings;
  scheduling?: SchedulingSettings;
  /** Who runs taxis and deliveries here (operator codes; null = TransPo). */
  operators?: { taxi?: string | null; parcel?: string | null };
  reason?: string;
}
/**
 * chain_radius_m null = no distance limit; out_of_city_cents null = no out-of-city charge.
 * search_radius_m: how far around the pickup to look (null = default ~5 km). fleet_broadcast: nobody
 * within it, offer to the whole fleet at once (first to accept). Both absent on older settings.
 */
export interface DispatchSettings {
  offer_timeout_sec: number; chain_enabled: boolean; chain_radius_m: number | null; out_of_city_cents: number | null;
  search_radius_m?: number | null; fleet_broadcast?: boolean;
}
export interface TariffPatch {
  base_fare_cents: number; per_km_cents: number; per_min_wait_cents: number; min_fare_cents: number;
  multiplier: number; max_surge_multiplier: number; reason?: string;
}
export interface SettingsChange {
  id: string; changed_at: string; changed_by: string | null; changed_by_name: string | null;
  area: 'market' | 'platform_fee' | 'brand' | 'receipt' | 'tax' | 'operator' | 'tariff' | 'driver_tax' | 'parcel' | 'inspection' | 'rider_alerts' | 'dispatch' | 'pickup_rules' | 'scheduling' | 'rating_reasons';
  target: string; before: unknown; after: unknown; reason: string | null;
}
export interface PlatformFeeReport {
  period: string;
  summary: { market: string; operator_code: string | null; operator_name?: string | null; service_type: ServiceType; trips: number; charged_cents: number; refunded_cents: number; fee_cents: number; fee_net_cents: number; paid_out_cents: number }[];
  total: { trips: number; charged_cents: number; fee_cents: number; fee_net_cents: number };
  detail: QuebecReport;
}

/** Accounting pages (Comptabilité): local dates, `to` exclusive; market CA-QC also matches CA-QC-GATINEAU. */
export interface AccountingQuery { from: string; to: string; market?: string; driver?: string; service?: ServiceType; group?: 'day' | 'month'; account?: StripeAccountKey }
export type AccountingCsvKind = 'summary' | 'ledger' | 'journal' | 'tax' | 'drivers' | 'stripe';
export interface AccountingSummary { from: string; to: string; group: 'day' | 'month'; rows: SummaryRow[]; total: SummaryRow; markets: string[] }
export interface AccountingTax { from: string; to: string; lines: TaxLine[]; transpo_total: TaxAmounts; drivers_total: TaxAmounts; reg_fees_cents: number }
export type DriverStatementTotals = ReturnType<typeof driverStatement>['totals'];
export interface AccountingDrivers { from: string; to: string; drivers: ({ driver_id: string; driver_name: string | null } & DriverStatementTotals)[] }
export interface AccountingStatement extends ReturnType<typeof driverStatement> {
  from: string; to: string;
  driver: { id: string; full_name: string | null; phone: string | null; email: string | null; gst_hst_number: string | null; qst_number: string | null };
  /** Companies the driver drove for in the period, under their legal names. */
  operators?: { code: string; legal_name: string; address: string | null; gst_hst_number: string | null; qst_number: string | null; neq: string | null; ctq_number: string | null }[];
  quick_method: { gst_cents: number; qst_cents: number } | null;
}
export interface AccountingLedger { from: string; to: string; entries: LedgerEntry[]; count: number }
export interface AccountingStripe extends ReturnType<typeof reconcile> {
  from: string; to: string; provider: string;
  /** The Stripe account reconciled, and every account (one each for rides and deliveries when separate). */
  account?: StripeAccountKey; accounts?: Omit<PaymentAccount, 'publishable_key'>[];
}

export interface AdminTripPayments {
  payments: { kind: 'fare' | 'fare_extra' | 'tip'; status: TripPayment['status'] | 'pending'; authorized_cents: number; captured_cents: number; refunded_cents: number; failure_code: string | null; disputed: boolean }[];
  transfers: { kind: 'fare' | 'fare_extra' | 'tip'; status: 'held' | 'sent' | 'failed'; amount_cents: number; reversed_cents: number; /** Kept for cash rides the driver was paid for. */ cash_offset_cents?: number | null; breakdown: Record<string, number> }[];
  refunds: { id: string; amount_cents: number; reversal_cents: number; reason: string; status: string; created_at: string }[];
}

/** One row of the staff trip search. */
export interface AdminTripRow {
  id: string;
  service_type: 'taxi' | 'parcel';
  operator_type: 'taxi' | 'ptc';
  status: TripStatusName;
  requested_at: string; started_at: string | null; completed_at: string | null; cancelled_at: string | null; scheduled_for: string | null;
  pickup_address: string | null; dropoff_address: string | null;
  estimate_cents: number; charged_cents: number | null;
  rider_id: string; rider_name: string | null; rider_phone: string | null;
  /** Street hail: a passenger with no account (rider_* empty), paid cash or by card on the pay page. */
  street_hail?: boolean; payment_method?: 'card' | 'cash' | 'invoice' | null; tip_cents?: number;
  driver_id: string | null; driver_name: string | null; driver_phone: string | null; driver_number?: number | null;
  /** A card dispute (chargeback) is open on one of the trip's payments. */
  disputed: boolean;
  refunded_cents: number;
  payment_status: string | null;
  /** Why it was cancelled (the rider's or driver's reason), when it was. */
  cancel_reason?: CancelReason | null; cancel_reason_by?: 'rider' | 'driver' | null;
}
export type TripStatusName = 'requested' | 'matched' | 'arrived' | 'in_progress' | 'picked_up' | 'completed' | 'cancelled' | 'unfulfilled';

/** Why a request ended with "No driver available", and each online driver checked (staff only). */
export interface NoDriverDiagnosis {
  reason: 'area_closed' | 'no_drivers_online' | 'no_drivers_nearby' | 'drivers_busy' | 'no_answer';
  diagnosis: { at: string; drivers: { driver_id: string; driver_number: number | null; name: string | null; issue: string; distance_m?: number; seen_sec_ago?: number }[] } | null;
}

export interface AdminTripDetail extends AdminTripRow {
  no_driver?: NoDriverDiagnosis | null;
  pickup: { lat: number; lng: number }; dropoff: { lat: number; lng: number };
  /** Rider changed the destination, or added a stop (kind stop_added), on the way: each with the new estimate, oldest first. */
  destination_changes?: { kind?: 'stop_added'; at: string; from_address: string | null; to_address: string | null; lat: number; lng: number; estimate_cents: number }[];
  /** Taxi stops between pickup and drop-off, in order. */
  stops?: { lat: number; lng: number; address: string | null }[];
  /** Ordered for someone else: who rides (rider_* ordered and pays). */
  passenger?: { name: string | null; phone: string | null } | null;
  /** Several taxis in one order: each taxi of it, taxi 1 first. */
  group?: { id: string; seq: number; status: TripStatusName; passenger_name: string | null; driver_number: number | null; driver_name: string | null }[] | null;
  vehicle: { plate: string; make: string; model: string } | null;
  parcel: { tier: string; recipient_name: string | null; recipient_phone?: string | null; pickup_contact?: { name: string; phone: string | null } | null; pod_method: string | null; picked_up_at: string | null; delivered_at: string | null;
    /** The sender's declaration and the two photos (see mediaUrl). */
    boxes?: number; label_code?: string | null; contents?: string | null; sender_confirmed_at?: string | null; pickup_photo_url?: string | null; dropoff_photo_url?: string | null } | null;
  meter: { distance_m: number; wait_seconds: number; source: string; device: { distance_m: number; wait_seconds: number } | null; trail: { distance_m: number; wait_seconds: number } | null } | null;
  distance_m: number; wait_seconds: number;
  receipt_number: number | null;
  trail: { points: number; first_at: string | null; last_at: string | null };
  /** Manual dispatch by staff (assign, re-dispatch, cancel), oldest first. */
  /** This trip's ratings both ways, when given. */
  ratings?: { of_driver: TripRating | null; of_rider: TripRating | null };
  staff_actions: { action: 'assign' | 'redispatch' | 'cancel'; reason: string | null; created_at: string; staff_name: string | null; from_driver_name: string | null; to_driver_name: string | null }[];
  /** Rider and driver cancels with their reason, oldest first. A driver's cancel can send the trip to another driver. */
  cancellations?: TripCancellation[];
  /** Party size (5+ = large vehicle), late-driver flag (0 on time, 1 late, 2 very late) and pickup times. */
  pickup_timing?: { passengers: number | null; has_pet?: boolean; extra_cargo?: boolean; pet_size?: PetSize | null; pet_note?: string | null; delay_level: number; delay_flagged_at: string | null; matched_at: string | null; arrived_at: string | null };
}

export interface TripCancellation {
  cancelled_by: 'rider' | 'driver'; reason: CancelReason; note: string | null; trip_status: TripStatusName;
  outcome: 'cancelled' | 'redispatched'; created_at: string; driver_id?: string | null; driver_name?: string | null; trip_id?: string;
}

/** A driver online that staff could give a trip to; blocked = why not (an error code), null = can take it. */
export interface DispatchCandidate {
  id: string; fleet_number?: number | null; full_name: string | null; phone: string | null; mode: 'taxi' | 'parcel' | 'both'; vehicle_type: string;
  distance_m: number | null; blocked: 'driver_not_available' | 'driver_busy' | 'driver_no_permit' | 'driver_too_few_seats' | null;
}

export interface AdminTripSearch {
  /** Trip id or its first 8 characters, phone, email, or a name or address. */
  q?: string;
  status?: TripStatusName | 'active';
  service_type?: 'taxi' | 'parcel';
  disputed?: boolean; refunded?: boolean;
  rider_id?: string; driver_id?: string;
  /** Local dates, YYYY-MM-DD. */
  from?: string; to?: string;
  before?: string; limit?: number;
}

/** One driver in full, for the portal's driver page. */
/** One entry of a driver's audit trail: a staff action, a note, a manual dispatch, or the sign-up itself. */
export interface DriverEvent {
  id: string;
  kind: 'status' | 'account_disabled' | 'account_enabled' | 'document_verified' | 'document_rejected' | 'vehicle_verified' | 'vehicle_struck_off'
    | 'tax_remitter' | 'note' | 'signed_up' | 'trip_assign' | 'trip_redispatch' | 'trip_cancel' | 'profile_updated' | 'vehicle_updated';
  detail: Record<string, unknown>; note: string | null; created_at: string; staff_user_id: string | null; staff_name: string | null;
}

/** A reason for fewer than 5 stars, in both languages. */
export interface RatingReasonText { fr: string; en: string }
export interface RatingReason extends RatingReasonText { id: string }
/** Who the reasons are about: riders rate the driver, drivers rate the customer. */
export type RatedSide = 'driver' | 'customer';
export interface TripRating { stars: number; comment: string | null; reasons?: RatingReasonText[]; created_at: string }

export interface AdminDriverProfile {
  driver: AdminDriver & {
    user_id: string; email: string | null; locale: string; disabled_at: string | null;
    gst_hst_number: string | null; qst_number: string | null; licence_file_number: string | null;
    registered_at: string | null; struck_off_at: string | null; home_jurisdiction: string | null;
    can_deliver_parcel?: boolean; conditions_verified_at?: string | null; last_seen_at?: string | null;
    /** Passenger seats declared (vans / 6+ seats); null = standard car. */
    passenger_seats?: number | null;
    photo_url?: string | null;
    /** Entered by the driver; null when missing or hidden from this staff role. */
    home_address?: HomeAddress | null;
  };
  /** null: identity documents are hidden from accounting and dispatch staff. */
  documents: { id: string; jurisdiction_code: string; permit_type: string; status: 'pending' | 'verified' | 'rejected' | 'expired' | 'superseded' | 'suspended'; issued_at?: string | null; expires_at: string | null; created_at: string; reviewed_at: string | null; review_note: string | null; has_document: boolean; reviewed_by?: string | null }[] | null;
  vehicle: (DriverVehicle & { conditions_verified_at?: string | null; created_at?: string }) | null;
  /** Last 30 days unless named otherwise. */
  stats: {
    completed: number; completed_30d: number; cancelled_30d: number; charged_30d_cents: number; fee_30d_cents: number; last_trip_at: string | null;
    cancelled_by_rider_30d?: number; cancelled_by_staff_30d?: number; taxi_completed?: number; parcel_completed?: number;
    tips_30d_cents?: number; distance_30d_m?: number; first_trip_at?: string | null; cancellation_rate?: number | null;
    cancelled_by_driver_30d?: number;
  };
  /** Cancels by reason: by this driver, and by riders on this driver's trips (30 days), plus the latest ones. */
  cancellations?: { by_driver_30d: Record<string, number>; by_rider_30d: Record<string, number>; by_driver_all: Record<string, number>; recent: TripCancellation[] };
  /** Trips offered over 30 days and the driver's answers. */
  offers?: { offered: number; accepted: number; declined: number; missed: number; acceptance_rate: number | null; recent_missed?: MissedOffer[] };
  /** average_recent: on the last 50 ratings; low: flagged for staff (under 4.0 with 5 or more). */
  rating?: { average: number | null; count: number; average_30d: number | null; count_30d: number; average_recent?: number | null; low?: boolean; by_stars: Record<string, number>; comments: { trip_id: string; stars: number; comment: string | null; reasons?: RatingReasonText[]; created_at: string }[] };
  online?: { online_7d_s: number; online_30d_s: number; shifts_30d: number; last_shift_at: string | null; on_shift: boolean | null };
  trips?: { id: string; service_type: 'taxi' | 'parcel'; status: TripStatusName; requested_at: string; completed_at: string | null; pickup_address: string | null; dropoff_address: string | null; distance_m: number; amount_cents: number | null; fee_cents: number; tip_cents: number; cancelled_by: 'rider' | 'driver' | 'staff' | 'system' | null; stars: number | null; rider_name: string | null; cancel_reason?: CancelReason | null }[];
  /** null for dispatch staff (no money). */
  payouts: { paid_30d_cents: number; held_cents: number; failed: number; paid_all_cents?: number } | null;
  /** Driver's share by month (12 months, newest first), from in-app payments. */
  earnings?: { month: string; trips: number; earned_cents: number; tips_cents: number; tax_cents: number; fee_cents: number }[] | null;
  transfers?: { id: string; trip_id: string; amount_cents: number; status: 'held' | 'sent' | 'failed'; created_at: string; sent_at: string | null; kind: 'fare' | 'fare_extra' | 'tip' }[] | null;
  payout_account?: { details_submitted: boolean; payouts_enabled: boolean; transfers_active: boolean; requirements_due: string[]; created_at: string; updated_at: string } | null;
  /** One per Stripe account the driver is paid through (rides, deliveries). */
  payout_accounts?: { stripe_account: StripeAccountKey; details_submitted: boolean; payouts_enabled: boolean; transfers_active: boolean; requirements_due: string[]; created_at: string; updated_at: string }[];
  notes?: DriverEvent[];
  status_history?: DriverEvent[];
  audit?: DriverEvent[];
  /** Admins and super admins can correct the profile and car. */
  can_edit?: boolean;
  /** Areas a driver can be attached to (jurisdiction code and name). */
  areas?: { code: string; name: string }[];
}

/** Staff corrections to a driver's profile: only the fields sent change. '' or null clears a number or the area. */
export interface DriverProfilePatch {
  fleet_number?: number; full_name?: string; locale?: 'fr-CA' | 'en-CA'; home_jurisdiction?: string | null;
  driver_class?: 'taxi_and_delivery' | 'delivery_only'; vehicle_type?: 'car' | 'suv_van' | 'ebike_scooter' | 'bicycle';
  taxi_approved?: boolean; in_register?: boolean; conditions_checked?: boolean;
  licence_file_number?: string | null; gst_hst_number?: string | null; qst_number?: string | null; reason?: string;
}
export type StaffVehicleInput = Omit<VehicleInput, 'licence_file_number'> & { colour?: string | null; reason?: string };

/** The staff live map: drivers in a working mode with their last GPS fix, and every open trip. */
export interface AdminLive {
  at: string;
  drivers: { id: string; fleet_number?: number | null; full_name: string | null; phone: string | null; mode: 'taxi' | 'parcel' | 'both'; vehicle_type: string; lat: number | null; lng: number | null; seen_at: string | null; stale: boolean; busy: boolean }[];
  trips: { id: string; service_type: 'taxi' | 'parcel'; status: TripStatusName; requested_at: string; scheduled_for: string | null; driver_id: string | null; driver_name: string | null; driver_number?: number | null; rider_name: string | null; pickup_address: string | null; dropoff_address: string | null; pickup: LatLng; dropoff: LatLng }[];
}

/** What each driver earned in a period from in-app payments, and where the money is. */
export interface PayoutReport {
  from: string; to: string;
  drivers: {
    driver_id: string; full_name: string | null; phone: string | null;
    /** The Stripe account the money was paid from (one row per driver and account). */
    stripe_account?: StripeAccountKey;
    trips: number; earned_cents: number; tips_cents: number; tax_cents: number; fee_cents: number; reversed_cents: number;
    /** Kept for TransPo's part of the cash rides the driver was paid for. */
    cash_offset_cents?: number;
    /** Sent to the driver's bank account, waiting for their payout setup, or refused by Stripe. */
    sent_cents: number; held_cents: number; failed_cents: number;
    payouts_ready: boolean; requirements_due: string[];
  }[];
  totals: { trips: number; earned_cents: number; tips_cents: number; tax_cents: number; fee_cents: number; reversed_cents: number; cash_offset_cents?: number; sent_cents: number; held_cents: number; failed_cents: number };
  /** Failed transfers, any date (latest 200). */
  failed: { id: string; trip_id: string; driver_id: string; full_name: string | null; amount_cents: number; created_at: string; kind: 'fare' | 'tip'; stripe_account?: StripeAccountKey }[];
  accounts?: { key: StripeAccountKey; label: string | null; services: ServiceType[] }[];
}

/** Someone who can open the admin portal. */
export type StaffRole = 'super_admin' | 'admin' | 'finance' | 'dispatcher' | 'reviewer';
export interface StaffMember {
  user_id: string; username?: string | null; email: string | null; full_name: string | null; staff_role: StaffRole; created_at: string; disabled_at: string | null; last_seen_at: string | null;
  /** Password state (admin portal sign-in is email + password set by a super admin). */
  has_password?: boolean; must_change_password?: boolean; password_set_at?: string | null; locked?: boolean;
}
/** A staff account made or reset by a super admin. `temporary_password` is shown once, when it was generated. */
export interface StaffPasswordResult { user_id: string; username?: string; email?: string | null; staff_role?: StaffRole; created?: boolean; temporary_password?: string }

/** A person found by the staff lookup (rider, and possibly also a driver or staff member). */
export interface AdminPerson {
  id: string; full_name: string | null; phone: string | null; email: string | null; locale: string;
  created_at: string; disabled_at: string | null; deleted_at: string | null;
  driver_id: string | null; staff_role: StaffRole | null;
  /** As a rider. */
  trips: number; last_trip_at: string | null; charged_cents: number; cancelled: number;
  /** Of those trips: taxi rides and parcels sent (null from older servers). */
  taxi_trips?: number; parcel_trips?: number;
  /** Given by drivers to this person as a customer. */
  rating?: RatingSummary;
}

/** Driver earnings for one period of one service. Card = paid to the driver through Stripe (tips included). */
export interface EarningsPeriod { trips: number; card_cents: number; cash_cents: number }
/** Driver: taxi rides and deliveries apart, as they can be paid from two separate Stripe accounts. */
export interface DriverEarnings {
  separate_accounts: boolean;
  services: {
    service: 'taxi' | 'parcel';
    stripe_account: StripeAccountKey | null;
    account_label: string | null;
    today: EarningsPeriod; week: EarningsPeriod; month: EarningsPeriod;
    /** All time: sent to the bank, and waiting for payout setup. */
    sent_cents: number; held_cents: number;
  }[];
  /** All services together per period: time online and how customers' payments were split. */
  totals?: Record<'today' | 'week' | 'month', EarningsTotals>;
}

/** Time online (seconds, any working mode) and what customers paid, split (taxes = GST/QST; other = e.g. CTQ fee). */
export interface EarningsTotals {
  online_seconds: number;
  fare_breakdown: { customer_cents: number; driver_cents: number; fee_cents: number; tax_cents: number; other_cents: number };
}

/** What a person can report about a ride. Staff read it; the other side is never told. */
export const REPORT_CATEGORIES = {
  rider: ['behaviour', 'safety', 'fare', 'lost_item', 'other'],
  driver: ['behaviour', 'safety', 'fare', 'damage', 'other'],
} as const;
export type ReportCategory = (typeof REPORT_CATEGORIES)['rider' | 'driver'][number];
export type ReportStatus = 'open' | 'in_review' | 'resolved';
/** The caller's own latest report on a ride. */
export interface TripReportState { category: ReportCategory; status: ReportStatus; created_at: string }

/** GET /v1/me/trips: one past ride or delivery of the rider. */
export interface RiderTripItem {
  id: string; service_type: 'taxi' | 'parcel'; status: 'completed' | 'cancelled' | 'unfulfilled'; ended_at: string;
  cancelled_by: 'rider' | 'driver' | 'staff' | 'system' | null;
  pickup_address: string | null; dropoff_address: string | null; distance_m: number;
  payment_method: 'card' | 'cash' | 'invoice' | null; tip_cents: number;
  /** null = nothing charged. */
  fare_cents: number | null;
  driver: { name: string | null; number: number | null; vehicle: { make: string; model: string; colour: string | null; plate: string } | null } | null;
  report: TripReportState | null;
  /** Stars this rider gave; can_rate = finished under 14 days ago and not rated yet. */
  my_stars?: number | null; can_rate?: boolean;
}

/** A ride offered to the driver that they let go (timeout) or declined. */
export interface MissedOffer {
  trip_id: string; result: 'timeout' | 'declined'; offered_at: string; service_type: 'taxi' | 'parcel';
  pickup_address: string | null; dropoff_address: string | null; distance_m: number; estimate_cents: number | null;
}

/** GET /v1/admin/trip-reports */
export interface AdminTripReport {
  id: string; trip_id: string; reported_by: 'rider' | 'driver'; category: ReportCategory; message: string | null; status: ReportStatus;
  staff_note: string | null; handled_at: string | null; handled_by_name: string | null; created_at: string;
  service_type: 'taxi' | 'parcel'; trip_status: TripStatusName; requested_at: string; pickup_address: string | null; dropoff_address: string | null;
  driver_id: string | null; driver_number: number | null; driver_name: string | null; driver_phone: string | null;
  rider_id: string | null; rider_name: string | null; rider_phone: string | null;
}

/** Ring of a new-ride push, picked in the driver app (sound file name without .wav, see apps/api/src/push.ts). */
export type OfferSound = 'offer_ring' | 'offer_ring_bells' | 'offer_ring_digital' | 'offer_ring_melody';

/** Driver Earnings tab: one finished trip and what it paid the driver (card = Stripe transfers, tips included). */
export interface DriverTripItem {
  id: string; service_type: 'taxi' | 'parcel'; status: 'completed' | 'cancelled'; ended_at: string;
  pickup_address: string | null; dropoff_address: string | null; distance_m: number; tip_cents: number;
  payment_method: string | null; card_cents: number;
  /** Cash ride: the driver's share of it. cash_due_cents = TransPo's part of the cash (missing from older servers, where cash_cents was all the cash). */
  cash_cents: number; cash_due_cents?: number;
  /** Company account: the driver's share, paid apart from card payouts. */
  invoice_cents?: number;
  /** The driver's share of a finished trip whose payment hasn't gone through yet (missing from older servers). */
  pending_cents?: number;
  /** Below: null or missing from older servers. fare_cents = what the customer paid (null = nothing charged). */
  fare_cents?: number | null; rider_first_name?: string | null; street_hail?: boolean;
  cancelled_by?: 'rider' | 'driver' | 'staff' | 'system' | null; cancel_reason?: CancelReason | null;
  /** The driver's latest report on this ride. */
  report?: TripReportState | null;
}
export type EarningsPeriodName = 'day' | 'week' | 'month' | 'year';
/** GET /v1/drivers/me/earnings/period: one day, week (from Monday), month or year. `to` is exclusive. */
export interface EarningsReport {
  period: EarningsPeriodName; from: string; to: string;
  /** The period under way: there is no next one. */
  current: boolean;
  total_cents: number; card_cents: number; cash_cents: number; invoice_cents: number; /** Finished trips not paid yet; in the total. Missing from older servers. */ pending_cents?: number; tips_cents: number;
  services: { service: 'taxi' | 'parcel'; trips: number; card_cents: number; cash_cents: number; invoice_cents: number; pending_cents?: number; tips_cents: number; distance_m: number }[];
  /** Cash the driver already holds, TransPo's part of it, and what TransPo pays for the period (below 0: off the next card payouts). */
  cash?: { collected_cents: number; due_cents: number; to_pay_cents: number };
  /** Per day (week, month) or per month (year); empty for a day. */
  bars: { from: string; total_cents: number; trips: number }[];
  fare_breakdown: EarningsTotals['fare_breakdown'];
  stats: { completed: number; cancelled: number; not_taken: number; online_seconds: number; distance_m: number; /** Tips excluded; null under 10 min online. */ per_hour_cents: number | null };
  trips: DriverTripItem[]; trips_cut: boolean;
}

export type EarningLineCode = 'fare' | 'tip' | 'gst' | 'qst' | 'fare_tax' | 'platform_fee' | 'fee_gst' | 'fee_qst' | 'fee_hst' | 'refund' | 'taxes_net' | 'unpaid' | 'cash' | 'cash_less';
interface TripPoint { lat: number; lng: number; address: string | null }
/** GET /v1/drivers/me/trips/:id: one past ride in full. */
export interface DriverTripDetail {
  id: string; service_type: 'taxi' | 'parcel'; status: 'completed' | 'cancelled'; cancelled_by: 'rider' | 'driver' | 'staff' | 'system' | null;
  street_hail: boolean; payment_method: 'card' | 'cash' | 'invoice' | null;
  /** First name and last initial; null for a street hail. */
  customer: { name: string | null; rating: PublicRating } | null;
  pickup: TripPoint; dropoff: TripPoint; stops: TripPoint[];
  /** The way driven with the customer; empty once the GPS trail is erased. */
  path: { lat: number; lng: number }[];
  times: Record<'requested_at' | 'accepted_at' | 'arrived_at' | 'started_at' | 'completed_at' | 'cancelled_at', string | null>;
  distance_m: number; wait_seconds: number; to_pickup_seconds: number | null; ride_seconds: number | null;
  estimate_cents: number | null; fare_cents: number | null;
  /** Lines add up to total_cents. */
  earnings: { total_cents: number; lines: { code: EarningLineCode; amount_cents: number }[]; /** Earned, but the customer's payment hasn't gone through yet. */ pending?: boolean };
  /** Cash ride: what the driver took, and TransPo's part of it. */
  cash?: { collected_cents: number; due_cents: number } | null;
  fare_breakdown: EarningsTotals['fare_breakdown'] | null;
  my_stars: number | null; can_rate: boolean; report: TripReportState | null;
}

export const PROVINCES = ['QC', 'ON', 'AB', 'BC', 'MB', 'NB', 'NL', 'NS', 'NT', 'NU', 'PE', 'SK', 'YT'] as const;
export interface HomeAddress { line: string; unit: string | null; city: string; province: (typeof PROVINCES)[number]; postal_code: string }

/** Driver Earnings tab: the last 7 days (oldest first, YYYY-MM-DD local) and the latest trips. */
export interface DriverTrips { days: { day: string; trips: number; card_cents: number; cash_cents: number }[]; trips: DriverTripItem[] }

export interface PayoutStatus {
  account: { details_submitted: boolean; payouts_enabled: boolean; transfers_active: boolean; requirements_due: string[] } | null;
  /** Earnings are being sent to the driver's bank. */
  ready: boolean;
  /** Earnings waiting for payout setup to finish. */
  held_cents: number;
  sent_cents: number;
  /** TransPo's part of the cash the driver collected, still to come off their next card payouts (all accounts together). */
  cash_due_cents?: number;
  /** Where the money goes (bank account or debit card, bank/brand + last 4); null = none added yet. */
  destination?: PayoutDestination | null;
  /** Who remits the GST/QST on this driver's fares ('driver': it is paid out to them and they remit it). */
  tax_remitter?: TaxRemitterMode;
  source?: 'driver' | 'market' | 'default';
  /** The Stripe account this status is for, the services it pays and who owns it. */
  stripe_account?: StripeAccountKey; services?: ServiceType[]; label?: string | null;
  /** Every Stripe account the driver earns through: one payout setup each (rides, deliveries). */
  accounts?: PayoutAccountStatus[];
}
export interface PayoutDestination { kind: 'bank_account' | 'card'; name: string | null; last4: string }
export type PayoutAccountStatus = Omit<PayoutStatus, 'accounts' | 'cash_due_cents' | 'tax_remitter' | 'source'> & { stripe_account: StripeAccountKey };

export interface DriverProfile {
  id: string;
  /** Driver ID: fleet / roof-light number (show with driverNumber()). */
  fleet_number?: number | null;
  driver_class: 'taxi_and_delivery' | 'delivery_only';
  can_drive_taxi: boolean;
  can_deliver_parcel: boolean;
  active_mode: DriverMode;
  status: 'pending_review' | 'approved' | 'suspended';
  vehicle_type: string;
  /** Passenger seats declared for a van / 6+ seat vehicle; null = standard car (4). */
  passenger_seats?: number | null;
  /** Preferences: takes cash at drop-off (false = the app doesn't offer "Paid in cash"). */
  accept_cash?: boolean;
  /** Preferences: lowest customer average this driver takes trips from (null = everyone). */
  min_rider_rating?: number | null;
  /** Preferences: takes rides with a pet / with extra cargo (false = not offered them). */
  accept_pets?: boolean;
  accept_extra_cargo?: boolean;
  /** Preferences: largest pet taken when accept_pets is on. */
  max_pet_size?: PetSize;
  /** The driver's photo, set by the office (see mediaUrl); null = none yet. */
  photo_url?: string | null;
}

/** Minimum customer ratings a driver may pick in Preferences (null = everyone). */
export const MIN_RIDER_RATING_CHOICES = [4.0, 4.3, 4.5, 4.7] as const;
export interface DriverPreferences { accept_cash: boolean; min_rider_rating: number | null; accept_pets: boolean; accept_extra_cargo: boolean; max_pet_size: PetSize }

export type DriverAccountStatus = 'pending_review' | 'approved' | 'suspended';

export interface AdminDriver {
  id: string;
  /** Completed taxi rides and deliveries (null from older servers). */
  taxi_trips?: number; parcel_trips?: number;
  /** Driver ID: fleet / roof-light number (show with driverNumber()). */
  fleet_number?: number | null;
  full_name: string | null;
  phone: string | null;
  driver_class: 'taxi_and_delivery' | 'delivery_only';
  vehicle_type: string;
  status: DriverAccountStatus;
  taxi_approved: boolean;
  /** Approved by a super admin without the document review, for testing. */
  test_driver?: boolean;
  active_mode: string;
  created_at: string;
  documents_verified: number;
  documents_pending: number;
  documents_rejected: number;
  /** The driver's own GST/QST mode (null = follows the market). */
  tax_remitter?: TaxRemitterMode | null;
  /** Given by riders (last 50 ratings); low = flagged for staff. */
  rating?: RatingSummary;
}

/** Staff view of an average: last 50 ratings, low = under 4.0 with 5 ratings or more (a flag, nothing is blocked). */
export interface RatingSummary { average: number | null; count: number; low: boolean }
/** What the other side sees: one decimal, null until 3 ratings ("new"). */
export interface PublicRating { average: number | null; count: number }

/** Staff: who has a low average, and the ratings under 5 stars of the last 30 days both ways. */
export interface AdminRatings {
  rules: { showAfter: number; window: number; lowAverage: number; lowMinCount: number };
  drivers: { id: string; full_name: string | null; phone: string | null; status: DriverAccountStatus; average: number; count: number; window_count: number; low_count: number }[];
  riders: { id: string; full_name: string | null; phone: string | null; disabled_at: string | null; average: number; count: number; window_count: number; low_count: number }[];
  recent: { rated: 'driver' | 'rider'; trip_id: string; stars: number; comment: string | null; reasons?: RatingReasonText[]; created_at: string; driver_id: string; rider_id: string; driver_name: string | null; rider_name: string | null }[];
}

export interface PendingPermit {
  id: string;
  driver_id: string;
  driver_name: string | null;
  jurisdiction_code: string;
  permit_type: string;
  expires_at: string | null;
  created_at: string;
  has_document: boolean;
  content_type: string | null;
  review_note: string | null;
}

/** Where to PUT a document photo; the URL is single-use and expires in minutes. */
export interface DocumentUpload {
  storage_key: string;
  url: string;
  method: 'PUT';
  headers: Record<string, string>;
  expires_at: string;
  max_bytes: number;
}

/** Latest status of each document the driver has sent. */
export interface DriverDocument {
  id: string;
  jurisdiction_code: string;
  permit_type: string;
  verified_status: 'pending' | 'verified' | 'rejected' | 'expired';
  review_note: string | null;
  /** The driver's own file; re-sent as-is so a resubmission keeps documents already on file. */
  storage_key: string | null;
  issued_at: string | null;
  expires_at: string | null;
  created_at: string;
}

/** A file picked on the device: a URI fetch() can read (file://, content://, blob:, data:). */
export interface LocalFile { uri: string; content_type: string }

export interface TariffRow {
  id: string;
  jurisdiction_code: string;
  service_type: ServiceType;
  period: string;
  window_start: string;
  window_end: string;
  base_fare_cents: number;
  per_km_cents: number;
  per_min_wait_cents: number;
  min_fare_cents?: number;
  taxes_included: boolean;
  max_surge_multiplier: number;
  multiplier: number;
  version: number;
  effective_from?: string;
}

export class ApiError extends Error {
  constructor(public status: number, public code: string, public detail?: string, public body?: Record<string, unknown>) {
    super(detail ?? code);
  }
}

/** Something that stops an account from being deleted right now. */
export type DeletionBlocker =
  | { code: 'active_trip'; trip_ids: string[] }
  | { code: 'unsettled_payment'; trip_ids: string[] }
  | { code: 'unpaid_payouts'; amount_cents: number; transfers: number }
  | { code: 'staff_account' };

export interface DeletionStatus {
  can_delete: boolean;
  blockers: DeletionBlocker[];
  /** Where the confirmation code goes, masked (e.g. "•••0101"). */
  confirm_by: { channel: 'sms' | 'email'; destination: string } | null;
  /** Trip and payment records are kept this many years (tax law), without the person's identity. */
  retention_years: number;
  retain_until_if_deleted_today: string;
}

export interface DeletionResult { user_id: string; driver_id: string | null; deleted_at: string; retain_until: string }

export type AppRole = 'rider' | 'driver' | 'admin';
/** GET /v1/admin/ops: `fail` makes /health/ops answer 503 for the uptime monitor. */
export type OpsCheckStatus = 'ok' | 'warn' | 'fail';
export interface OpsCheck { name: string; status: OpsCheckStatus; value: number | string | null; detail?: string }
export interface OpsReport { ok: boolean; status: OpsCheckStatus; at: string; checks: OpsCheck[] }

export interface Account {
  id: string;
  phone: string | null;
  email: string | null;
  full_name: string | null;
  locale: 'fr-CA' | 'en-CA';
  staff_role: StaffRole | null;
  /** Portal sign-in name (staff only). */
  username?: string | null;
  /** Staff signed in with a temporary password: the portal only lets them choose their own. */
  must_change_password?: boolean | null;
  driver_id: string | null;
  /** This person drives: only staff can change their name. */
  name_locked?: boolean;
  /** Confirmed with a code. A confirmed email is what lets the person recover the account without their phone. */
  phone_verified?: boolean;
  email_verified?: boolean;
}

/** One accepted version of a legal document (see legal.ts). */
export interface Consent { document: string; version: string; accepted_at: string }

/** A sign-in that just happened: new account (show sign-up), or recovery by email (ask for the new number). */
export type SignInResult = Session & { newAccount: boolean; recovered: boolean };

/** What a sign-in code is for: signing in, or recovering an account by its confirmed email. */
export type SignInPurpose = 'sign_in' | 'recover';
/** What the person chose on the first screen: sign in to an existing account, or create one. */
export type SignInIntent = 'sign_in' | 'sign_up';

export interface Session {
  access_token: string;
  refresh_token: string;
  /** Epoch ms when the access token stops working. */
  expires_at: number;
  role: AppRole;
  user: Account;
}

export interface OtpChallenge {
  challenge_id: string;
  channel: 'sms' | 'email';
  expires_in: number;
  /** Seconds before another code can be sent to the same phone or email. */
  resend_after?: number;
  /** Development servers and demo mode only. */
  dev_code?: string;
}

/** Where the app keeps the session: secure storage on phones, localStorage on the web. */
export interface SessionStore {
  load(): Promise<Session | null> | Session | null;
  save(s: Session | null): Promise<void> | void;
}

/** Keeps the session in memory only (tests, server-side). */
export function memoryStore(initial: Session | null = null): SessionStore {
  let s = initial;
  return { load: () => s, save: (x) => { s = x; } };
}

export interface ClientOptions {
  baseUrl?: string;
  /** Which app this is. Sign-in only opens sessions for this role. */
  role?: AppRole;
  store?: SessionStore;
  /** Called when the session ends (sign-out, expiry, revoked). */
  onSignedOut?: () => void;
  fetchImpl?: typeof fetch;
  /** Demo mode only: speeds up the simulated live feed (tests). */
  demoSpeedup?: number;
  /** The app's market (e.g. 'CA-QC'): sign-in texts then carry that market's brand name. */
  market?: string;
}

/** Code accepted by demo mode. */
export const DEMO_CODE = '123456';

/** Demo mode: the lists every server starts with (db/migrations/0048_rating_reasons.sql). */
export const DEMO_RATING_REASONS: Record<RatedSide, RatingReason[]> = {
  driver: [
    { id: 'demo-d1', fr: 'En retard', en: 'Late' }, { id: 'demo-d2', fr: 'Conduite', en: 'Driving' }, { id: 'demo-d3', fr: 'Véhicule pas propre', en: 'Car not clean' },
    { id: 'demo-d4', fr: 'Comportement', en: 'Behaviour' }, { id: 'demo-d5', fr: 'Trajet', en: 'Route' }, { id: 'demo-d6', fr: 'Autre', en: 'Other' },
  ],
  customer: [
    { id: 'demo-c1', fr: 'M’a fait attendre', en: 'Made me wait' }, { id: 'demo-c2', fr: 'Comportement', en: 'Behaviour' }, { id: 'demo-c3', fr: 'A laissé des saletés', en: 'Left a mess' },
    { id: 'demo-c4', fr: 'Mauvaise adresse', en: 'Wrong address' }, { id: 'demo-c5', fr: 'Problème de paiement', en: 'Payment problem' }, { id: 'demo-c6', fr: 'Autre', en: 'Other' },
  ],
};

export function createClient(opts: ClientOptions = {}) {
  const demoCards: SavedCard[] = [];
  const base = opts.baseUrl?.replace(/\/$/, '');
  const f = opts.fetchImpl ?? fetch;
  const demo = !base;
  const demoLive = demo ? new DemoLive(opts.demoSpeedup ?? 1) : null;
  const role: AppRole = opts.role ?? 'rider';
  const store = opts.store ?? memoryStore();
  let refreshing: Promise<Session | null> | null = null;

  type TokenResponse = Omit<Session, 'expires_at'> & { expires_in: number };
  const toSession = (r: TokenResponse): Session => ({
    access_token: r.access_token, refresh_token: r.refresh_token, role: r.role, user: r.user,
    expires_at: Date.now() + r.expires_in * 1000,
  });

  const REQUEST_TIMEOUT_MS = 45_000;
  async function raw<T>(path: string, init: RequestInit = {}, token?: string): Promise<{ res: Response; body: T & { error?: string; detail?: string } }> {
    const headers: Record<string, string> = { 'content-type': 'application/json' };
    if (token) headers.authorization = `Bearer ${token}`;
    // A request that never answers (weak signal, server down) fails after 45 s, so no button spins forever.
    const ctl = init.signal ? null : new AbortController();
    const timer = ctl ? setTimeout(() => ctl.abort(), REQUEST_TIMEOUT_MS) : null;
    let res: Response;
    try {
      res = await f(`${base}${path}`, { ...init, ...(ctl ? { signal: ctl.signal } : {}), headers: { ...headers, ...(init.headers as Record<string, string>) } });
    } catch (e) {
      if (ctl?.signal.aborted) throw new ApiError(0, 'network_timeout');
      throw e;
    } finally { if (timer) clearTimeout(timer); }
    const body = res.status === 204 ? ({} as never)
      : (res.headers.get('content-type') ?? '').includes('text/csv') ? ({ csv: await res.text() } as never)
      : await res.json().catch(() => ({}));
    return { res, body };
  }

  async function endSession() {
    await store.save(null);
    opts.onSignedOut?.();
  }

  /** One refresh at a time: parallel requests share it, since a reused refresh token ends the session. */
  function refresh(): Promise<Session | null> {
    refreshing ??= (async () => {
      const current = await store.load();
      if (!current) return null;
      const { res, body } = await raw<TokenResponse>('/v1/auth/refresh', { method: 'POST', body: JSON.stringify({ refresh_token: current.refresh_token }) });
      if (res.ok) {
        const next = toSession(body);
        await store.save(next);
        return next;
      }
      if (res.status === 401 || res.status === 403) await endSession();
      return null; // network or server error: keep the session and try again later
    })().finally(() => { refreshing = null; });
    return refreshing;
  }

  async function call<T>(path: string, init: RequestInit = {}): Promise<T> {
    let session = await store.load();
    if (session && session.expires_at - Date.now() < 30_000) session = (await refresh()) ?? session;
    let { res, body } = await raw<T>(path, init, session?.access_token);
    if (res.status === 401 && session) {
      const next = await refresh();
      if (next) ({ res, body } = await raw<T>(path, init, next.access_token));
    }
    if (!res.ok) throw new ApiError(res.status, body.error ?? 'request_failed', body.detail, body as unknown as Record<string, unknown>);
    return body as T;
  }

  const demoConsents: Consent[] = [];
  const demoKnown = new Set<string>();

  async function confirmContact(path: string, challenge: OtpChallenge, code: string, demoPatch: Partial<Account>): Promise<Account> {
    const s = await store.load();
    let user: Account;
    if (demo) {
      if (code.trim() !== DEMO_CODE) throw new ApiError(400, 'wrong_code', undefined, { attempts_left: 4 });
      if (!s) throw new ApiError(401, 'unauthenticated');
      user = { ...s.user, ...Object.fromEntries(Object.entries(demoPatch).filter(([, v]) => v !== null)) } as Account;
    } else {
      user = (await call<{ user: Account }>(path, { method: 'POST', body: JSON.stringify({ challenge_id: challenge.challenge_id, code: code.trim() }) })).user;
    }
    const now = await store.load();
    if (now) await store.save({ ...now, user });
    return user;
  }

  async function demoSignIn(dest: { phone?: string; email?: string }): Promise<Session> {
    const s: Session = {
      access_token: 'demo', refresh_token: 'demo', expires_at: Date.now() + 365 * 86_400_000, role,
      user: { id: `demo-${role}`, phone: dest.phone ?? null, email: dest.email ?? null, full_name: null, locale: 'fr-CA', staff_role: role === 'admin' ? 'super_admin' : null, driver_id: role === 'driver' ? demoDriver.id : null },
    };
    await store.save(s);
    return s;
  }

  return {
    demo,
    role,
    auth: {
      /** Sends a 6-digit code by SMS (phone) or email. */
      /**
       * Sends a 6-digit code by SMS (phone) or email. `purpose: 'recover'` (email only): "I lost my phone
       * number", opens the account that confirmed this email. Errors carry `retry_after` (seconds) in
       * `error.body` for `resend_too_soon` and `too_many_codes`.
       */
      async start(dest: { phone: string } | { email: string }, locale: 'fr-CA' | 'en-CA' = 'fr-CA', purpose: SignInPurpose = 'sign_in'): Promise<OtpChallenge> {
        if (demo) return { challenge_id: '00000000-0000-4000-8000-000000000000', channel: 'phone' in dest ? 'sms' : 'email', expires_in: 600, resend_after: 30, dev_code: DEMO_CODE };
        const { res, body } = await raw<OtpChallenge>('/v1/auth/otp/start', {
          method: 'POST',
          body: JSON.stringify({ ...dest, role, locale, ...(opts.market ? { market: opts.market } : {}), ...(purpose !== 'sign_in' ? { purpose } : {}) }),
        });
        if (!res.ok) throw new ApiError(res.status, body.error ?? 'request_failed', body.detail, body as unknown as Record<string, unknown>);
        return body;
      },
      /**
       * Trades the code for a session and stores it. A wrong code's error has `attempts_left` in `error.body`.
       * `intent: 'sign_in'` opens an existing account only: with none, it throws `no_account` (404) and the same
       * code can be sent again with `intent: 'sign_up'`. Demo mode has no accounts to look up and always signs in.
       */
      async verify(challenge: OtpChallenge, code: string, dest?: { phone?: string; email?: string }, purpose: SignInPurpose = 'sign_in', intent?: SignInIntent): Promise<SignInResult> {
        if (demo) {
          if (code.trim() !== DEMO_CODE) throw new ApiError(400, 'wrong_code', undefined, { attempts_left: 4 });
          const known = demoKnown.has(dest?.phone ?? dest?.email ?? '');
          demoKnown.add(dest?.phone ?? dest?.email ?? '');
          return { ...(await demoSignIn(dest ?? {})), newAccount: purpose === 'sign_in' && intent !== 'sign_in' && !known, recovered: purpose === 'recover' };
        }
        const { res, body } = await raw<TokenResponse & { new_account?: boolean; recovered?: boolean }>('/v1/auth/otp/verify', { method: 'POST', body: JSON.stringify({ challenge_id: challenge.challenge_id, code: code.trim(), ...(intent && purpose === 'sign_in' ? { intent } : {}) }) });
        if (!res.ok) throw new ApiError(res.status, body.error ?? 'request_failed', body.detail, body as unknown as Record<string, unknown>);
        const s = toSession(body);
        await store.save(s);
        return { ...s, newAccount: !!body.new_account, recovered: !!body.recovered };
      },
      /**
       * Admin portal sign-in with the username (or email) and password a super admin gave. Errors: invalid_credentials (401),
       * account_locked (423, `retry_after` in error.body), too_many_attempts (429). A temporary password signs in
       * with `user.must_change_password`: call changeStaffPassword next.
       */
      async staffSignIn(login: string, password: string): Promise<Session> {
        if (demo) return demoSignIn({ email: login });
        const { res, body } = await raw<TokenResponse>('/v1/auth/staff/login', { method: 'POST', body: JSON.stringify({ login: login.trim(), password }) });
        if (!res.ok) throw new ApiError(res.status, body.error ?? 'request_failed', body.detail, body as unknown as Record<string, unknown>);
        const s = toSession(body);
        await store.save(s);
        return s;
      },
      /** Staff choose a new password (needs the current one). Other portal sessions end; this one is renewed. */
      async changeStaffPassword(current: string, next: string): Promise<Session> {
        if (demo) return (await store.load())!;
        const body = await call<TokenResponse>('/v1/auth/staff/password', { method: 'POST', body: JSON.stringify({ current_password: current, new_password: next }) });
        const s = toSession(body);
        await store.save(s);
        return s;
      },
      /** Legal documents this person accepted (pass to pendingLegalDocs to see what is left to accept). */
      async consents(): Promise<Consent[]> {
        if (demo) return [...demoConsents];
        return (await call<{ consents: Consent[] }>('/v1/me/consents')).consents;
      },
      async acceptConsents(docs: { document: string; version: string }[], locale: 'fr-CA' | 'en-CA' = 'fr-CA'): Promise<Consent[]> {
        if (demo) {
          const at = new Date().toISOString();
          for (const d of docs) if (!demoConsents.some((c) => c.document === d.document && c.version === d.version)) demoConsents.push({ ...d, accepted_at: at });
          return [...demoConsents];
        }
        return (await call<{ consents: Consent[] }>('/v1/me/consents', { method: 'POST', body: JSON.stringify({ documents: docs, locale }) })).consents;
      },
      /** Sends a code to an email to add (or replace) on the account. */
      requestEmailCode(email: string, locale: 'fr-CA' | 'en-CA' = 'fr-CA'): Promise<OtpChallenge> {
        if (demo) return Promise.resolve({ challenge_id: '00000000-0000-4000-8000-000000000002', channel: 'email', expires_in: 600, resend_after: 30, dev_code: DEMO_CODE });
        return call('/v1/me/email/code', { method: 'POST', body: JSON.stringify({ email, locale }) });
      },
      /** Confirms the email with its code. Errors: wrong_code, code_expired, email_in_use. */
      async confirmEmail(challenge: OtpChallenge, code: string, email?: string): Promise<Account> {
        return confirmContact('/v1/me/email', challenge, code, { email: email ?? null, email_verified: true });
      },
      /** Sends an SMS code to a new phone number for the account. */
      requestPhoneCode(phone: string, locale: 'fr-CA' | 'en-CA' = 'fr-CA'): Promise<OtpChallenge> {
        if (demo) return Promise.resolve({ challenge_id: '00000000-0000-4000-8000-000000000003', channel: 'sms', expires_in: 600, resend_after: 30, dev_code: DEMO_CODE });
        return call('/v1/me/phone/code', { method: 'POST', body: JSON.stringify({ phone, locale }) });
      },
      /** Replaces the phone number (other devices are signed out). Errors: wrong_code, code_expired, phone_in_use. */
      async confirmPhone(challenge: OtpChallenge, code: string, phone?: string): Promise<Account> {
        return confirmContact('/v1/me/phone', challenge, code, { phone: phone ?? null, phone_verified: true });
      },
      /** The stored session, refreshed if its access token has expired. Null when signed out. */
      async restore(): Promise<Session | null> {
        const s = await store.load();
        if (!s || demo || s.expires_at > Date.now() + 30_000) return s;
        return (await refresh()) ?? (await store.load());
      },
      async signOut(): Promise<void> {
        const s = await store.load();
        if (s && !demo) await raw('/v1/auth/logout', { method: 'POST', body: '{}' }, s.access_token).catch(() => undefined);
        await endSession();
      },
      async me(): Promise<{ role: AppRole; user: Account }> {
        if (demo) {
          const s = await store.load();
          if (!s) throw new ApiError(401, 'unauthenticated');
          return { role: s.role, user: s.user };
        }
        return call('/v1/me');
      },
      /** Account deletion, step 1: what will happen and whether anything blocks it (active trip, unpaid payouts...). */
      async deletionStatus(): Promise<DeletionStatus> {
        if (demo) {
          const s = await store.load();
          if (!s) throw new ApiError(401, 'unauthenticated');
          const dest = s.user.phone ?? s.user.email ?? '';
          return { can_delete: true, blockers: [], confirm_by: { channel: s.user.phone ? 'sms' : 'email', destination: `•••${dest.slice(-4)}` }, retention_years: 6, retain_until_if_deleted_today: `${new Date().getFullYear() + 7}-01-01` };
        }
        return call('/v1/me/deletion');
      },
      /** Step 2: sends a fresh code to the account's own phone (or email). */
      async requestDeletionCode(locale?: 'fr-CA' | 'en-CA'): Promise<OtpChallenge & { destination: string }> {
        if (demo) return { challenge_id: '00000000-0000-4000-8000-000000000001', channel: 'sms', expires_in: 600, dev_code: DEMO_CODE, destination: '' };
        return call('/v1/me/deletion/code', { method: 'POST', body: JSON.stringify(locale ? { locale } : {}) });
      },
      /**
       * Step 3: deletes the account for good and signs out. Throws ApiError 'cannot_delete_yet'
       * (blockers in error.body.blockers), 'wrong_code' or 'code_expired'.
       */
      async deleteAccount(challenge: { challenge_id: string }, code: string, source: 'app' | 'web' = 'app'): Promise<DeletionResult> {
        let r: DeletionResult;
        if (demo) {
          if (code.trim() !== DEMO_CODE) throw new ApiError(400, 'wrong_code');
          const s = await store.load();
          r = { user_id: s?.user.id ?? '', driver_id: s?.user.driver_id ?? null, deleted_at: new Date().toISOString(), retain_until: `${new Date().getFullYear() + 7}-01-01` };
        } else {
          r = await call<DeletionResult>('/v1/me/delete', { method: 'POST', body: JSON.stringify({ challenge_id: challenge.challenge_id, code: code.trim(), source }) });
        }
        await endSession();
        return r;
      },
      async updateProfile(p: { full_name?: string; locale?: 'fr-CA' | 'en-CA' }): Promise<{ role: AppRole; user: Account }> {
        const s = await store.load();
        if (demo) {
          if (!s) throw new ApiError(401, 'unauthenticated');
          const next = { ...s, user: { ...s.user, ...p } };
          await store.save(next);
          return { role: next.role, user: next.user };
        }
        const r = await call<{ role: AppRole; user: Account }>('/v1/me', { method: 'PATCH', body: JSON.stringify(p) });
        if (s) await store.save({ ...s, user: r.user });
        return r;
      },
    },
    /** The brand to show for a market ('CA-QC') or a place. Public: works before sign-in. */
    brand(where: { market: string } | LatLng): Promise<Brand> {
      if (demo) return Promise.resolve(demoBrand(where));
      const qs = 'market' in where ? `market=${encodeURIComponent(where.market)}` : `lat=${where.lat}&lng=${where.lng}`;
      return raw<Brand>(`/v1/brand?${qs}`).then(({ res, body }) => {
        if (!res.ok) throw new ApiError(res.status, body.error ?? 'request_failed', body.detail);
        return body;
      });
    },
    quote(req: QuoteRequest): Promise<QuoteResponse> {
      return demo ? Promise.resolve().then(() => demoQuote(req)) : call('/v1/quotes', { method: 'POST', body: JSON.stringify(req) });
    },
    createTrip(req: TripRequest): Promise<Trip> {
      if (demo) {
        let q: QuoteResponse;
        try { q = demoQuote(req); } catch (e) { return Promise.reject(e); }
        const proof = req.parcel?.proof_required ?? 'pin';
        const n = req.service_type === 'taxi' ? Math.max(1, req.taxis ?? 1) : 1;
        if (n > 1) {
          // Several taxis: one demo trip each, offered one after the other.
          const gid = `demo-group-${Date.now()}`;
          const trips: Trip[] = Array.from({ length: n }, (_, i) => ({
            id: `demo-${Date.now()}-${i + 1}`, service_type: 'taxi', status: 'requested', total_cents: q.estimate.total_cents,
            requested_at: new Date().toISOString(), estimate: q.estimate, group_id: gid, group_seq: i + 1,
            passenger_name: req.passenger_contacts?.[i]?.name ?? null,
          }));
          trips.forEach((t, i) => setTimeout(() => demoLive!.riderRequested(t, req.pickup, req.dropoff, undefined,
            req.stops?.map((x) => ({ lat: x.lat, lng: x.lng, address: x.address ?? null })), { id: gid, seq: i + 1, size: n }), i * 400));
          return Promise.resolve({ ...trips[0]!, group: { id: gid, size: n, trips } });
        }
        const id = `demo-${Date.now()}`;
        const trip: Trip = {
          id, service_type: req.service_type, status: 'requested', total_cents: q.estimate.total_cents,
          requested_at: new Date().toISOString(), estimate: q.estimate,
          delivery_pin: req.parcel && proof !== 'photo' ? String(1000 + Math.floor(Math.random() * 9000)) : undefined,
          ...(req.parcel && q.parcel_tier ? {
            tracking_token: id, tracking_url: `/track/${id}`,
            parcel: { size: req.parcel.size, proof_required: proof, ...q.parcel_tier, boxes: req.parcel.boxes ?? 1, label_code: demoLabel() },
          } : {}),
        };
        setTimeout(() => demoLive!.riderRequested(trip, req.pickup, req.dropoff, req.parcel ? { proof: trip.parcel!.proof_required, recipient: req.parcel.recipient_name, dropoff_address: req.dropoff_address ?? null, size: trip.parcel!.tier, express: !!req.parcel.is_express, boxes: trip.parcel!.boxes ?? 1, contents: req.parcel.contents, label_code: trip.parcel!.label_code ?? 'K7P4' } : undefined,
          req.stops?.map((x) => ({ lat: x.lat, lng: x.lng, address: x.address ?? null }))), 0);
        return Promise.resolve(trip);
      }
      return call('/v1/trips', { method: 'POST', body: JSON.stringify(req) });
    },
    /** Driver: the trip's tariff and taxes, to run its meter (taxi only). */
    tripMeter(id: string): Promise<TripMeterRates> {
      if (demo) {
        const t = presets.OTTAWA_TAXI;
        return Promise.resolve({ trip_id: id, tariff: t, tax_rules: mergeTaxRules([presets.OTTAWA_TAX, presets.ON_TAX]), operator_type: 'taxi', conditions: [], tip_cents: 0, started_at: null });
      }
      return call(`/v1/trips/${id}/meter`);
    },
    /** Rider: company accounts this rider may bill rides to (TripRequest.bill_to). */
    /** Is the promo code good for this kind of ride; with the estimate's total and TransPo's fee, about how much off. */
    checkPromo(req: { code: string; service_type: 'taxi' | 'parcel'; total_cents?: number; fee_cents?: number }): Promise<PromoInfo> {
      if (demo) {
        const code = req.code.trim().toUpperCase();
        if (code !== 'DEMO10') return Promise.reject(new ApiError(404, 'promo_not_found'));
        const est = req.total_cents != null && req.fee_cents != null ? Math.min(Math.round(req.total_cents * 0.1), req.fee_cents) : null;
        return Promise.resolve({ code, description: '10 %', kind: 'percent', value: 10, max_discount_cents: null, service_type: null, ends_at: null, estimated_discount_cents: est });
      }
      return call('/v1/promos/check', { method: 'POST', body: JSON.stringify(req) });
    },
    businessAccounts(): Promise<{ accounts: RiderBusinessAccount[] }> {
      return demo ? Promise.resolve({ accounts: [] }) : call('/v1/business/me');
    },
    getTrip(id: string): Promise<LiveTrip> {
      return call(`/v1/trips/${id}`);
    },
    /** Rider: rate the driver; driver: rate the customer. A finished trip, 1-5 stars, optional comment and reasons (ids, under 5 stars), once. 409 already_rated. */
    rateTrip(id: string, stars: number, comment?: string, reasons?: string[]): Promise<{ trip_id: string; stars: number; comment: string | null; created_at: string }> {
      return demo ? Promise.resolve({ trip_id: id, stars, comment: comment ?? null, created_at: new Date().toISOString() })
        : call(`/v1/trips/${id}/rating`, { method: 'POST', body: JSON.stringify({ stars, ...(comment ? { comment } : {}), ...(reasons?.length ? { reasons } : {}) }) });
    },
    /** What to choose from under 5 stars: about the driver in the rider app, about the customer in the driver app. */
    ratingReasons(): Promise<{ reasons: RatingReason[] }> {
      return demo ? Promise.resolve({ reasons: DEMO_RATING_REASONS[role === 'driver' ? 'customer' : 'driver'] }) : call('/v1/rating-reasons');
    },
    /** Rider: past rides and deliveries, newest first (before = ISO time, to load older ones). */
    myTrips(opts: { limit?: number; before?: string } = {}): Promise<{ trips: RiderTripItem[] }> {
      if (demo) return Promise.resolve({ trips: [] });
      const q = new URLSearchParams();
      if (opts.limit) q.set('limit', String(opts.limit));
      if (opts.before) q.set('before', opts.before);
      return call(`/v1/me/trips?${q}`);
    },
    /** Driver: rides offered in the last 30 days that they didn't take. */
    missedOffers(): Promise<{ days: number; offers: MissedOffer[] }> {
      if (demo) {
        return Promise.resolve({ days: 30, offers: [
          { trip_id: 'demo-m1', result: 'timeout', offered_at: new Date(Date.now() - 5_400_000).toISOString(), service_type: 'taxi', pickup_address: '85 rue Bellehumeur, Gatineau', dropoff_address: '1 boul. du Casino, Gatineau', distance_m: 7100, estimate_cents: 2240 },
        ] });
      }
      return call('/v1/drivers/me/missed-offers');
    },
    /** Rider: report the driver; driver: report the customer. Goes to staff only. */
    reportTrip(id: string, category: ReportCategory, message?: string): Promise<{ id: string } & TripReportState> {
      if (demo) return Promise.resolve({ id: `demo-report-${id}`, category, status: 'open', created_at: new Date().toISOString() });
      return call(`/v1/trips/${id}/report`, { method: 'POST', body: JSON.stringify({ category, ...(message ? { message } : {}) }) });
    },
    /** A file link from the API as an absolute URL (the local file store gives paths on the API). */
    mediaUrl(url: string | null | undefined): string | null {
      return url ? (url.startsWith('/') ? `${base ?? ''}${url}` : url) : null;
    },
    /** Your own average: as a customer in the rider app, as a driver in the driver app (null until 3 ratings). */
    myRating(): Promise<PublicRating> {
      return demo ? Promise.resolve({ average: 4.9, count: 27 }) : call('/v1/me/rating');
    },
    /** Rider: move a booked ride to another pickup time (before dispatch starts). */
    reschedule(id: string, scheduled_for: string): Promise<LiveTrip> {
      return demo ? Promise.resolve(demoLive!.reschedule(id, scheduled_for)) : call(`/v1/trips/${id}/schedule`, { method: 'PATCH', body: JSON.stringify({ scheduled_for }) });
    },
    /**
     * Rider: change the destination of a taxi ride, also during the ride. The driver's navigation
     * reroutes; the meter still sets the fare, `estimate` is the new estimate for the whole trip.
     */
    changeDestination(id: string, dropoff: LatLng, dropoff_address?: string): Promise<{ trip: LiveTrip; estimate: Quote }> {
      if (demo) {
        const trip = demoLive!.changeDestination(id, dropoff, dropoff_address ?? null);
        const q = demoQuote({ service_type: 'taxi', pickup: trip.pickup, dropoff, stops: trip.stops?.map((x) => ({ lat: x.lat, lng: x.lng })) });
        return Promise.resolve({ trip: { ...trip, estimate_cents: q.estimate.total_cents }, estimate: q.estimate });
      }
      return call(`/v1/trips/${id}/destination`, { method: 'PATCH', body: JSON.stringify({ dropoff, dropoff_address }) });
    },
    /** Rider: add a stop to a taxi ride, also during the ride. The destination stays; the stop comes after the existing ones. */
    addStop(id: string, stop: LatLng & { address?: string }): Promise<{ trip: LiveTrip; estimate: Quote }> {
      if (demo) {
        const trip = demoLive!.addStop(id, { lat: stop.lat, lng: stop.lng, address: stop.address ?? null });
        const q = demoQuote({ service_type: 'taxi', pickup: trip.pickup, dropoff: trip.dropoff, stops: trip.stops?.map((x) => ({ lat: x.lat, lng: x.lng })) });
        return Promise.resolve({ trip: { ...trip, estimate_cents: q.estimate.total_cents }, estimate: q.estimate });
      }
      return call(`/v1/trips/${id}/stops`, { method: 'POST', body: JSON.stringify({ stop }) });
    },
    /** Rider, when the driver is late: give the trip to another driver (no fee). */
    newDriver(id: string): Promise<LiveTrip> {
      return demo ? Promise.resolve(demoLive!.newDriver(id)) : call(`/v1/trips/${id}/new-driver`, { method: 'POST', body: '{}' });
    },
    /** Rider: cancel before pickup, with a reason ("other" needs a note). No fee. */
    cancelTrip(id: string, reason?: RiderCancelReason, note?: string): Promise<LiveTrip> {
      return demo ? Promise.resolve(demoLive!.cancel(id))
        : call(`/v1/trips/${id}/cancel`, { method: 'POST', body: JSON.stringify(reason ? { reason, ...(note ? { note } : {}) } : {}) });
    },
    /**
     * Driver: cancel before pickup, with a reason. outcome 'cancelled' (no-show, rider asked, unsafe) ends
     * the trip; 'redispatched' sends it to another driver. Either way it leaves this driver's list.
     */
    driverCancelTrip(id: string, reason: DriverCancelReason, note?: string): Promise<LiveTrip & { outcome: 'cancelled' | 'redispatched' }> {
      if (demo) {
        try { return Promise.resolve({ ...demoLive!.cancel(id), outcome: driverCancelEndsTrip(reason) ? 'cancelled' : 'redispatched' }); }
        catch (e) { return Promise.reject(new ApiError(409, (e as Error).message)); }
      }
      return call(`/v1/trips/${id}/driver-cancel`, { method: 'POST', body: JSON.stringify({ reason, ...(note ? { note } : {}) }) });
    },
    /**
     * Driver: arrived -> in_progress / picked_up -> completed. Parcels need proof to complete:
     * the storage key of a photo from uploadProofPhoto() at the pickup and at the drop-off, plus the recipient's PIN if asked.
     * Taxis send the phone meter's reading at drop-off; the API checks it against the GPS trail and the rider pays the meter.
     */
    async updateTripStatus(id: string, status: 'arrived' | 'in_progress' | 'picked_up' | 'completed', proof?: string | { pin?: string; photo_key?: string }, meter?: { distance_m: number; wait_seconds: number }, payment?: DropoffPayment, pauses?: MeterPauseSpan[]): Promise<LiveTrip & { payment?: { status: string; charged_cents?: number } }> {
      const p = typeof proof === 'string' ? { pin: proof } : proof ?? {};
      if (!demo) return call(`/v1/trips/${id}/status`, { method: 'POST', body: JSON.stringify({ status, ...p, meter, payment, ...(pauses?.length ? { pauses } : {}) }) });
      try { return demoLive!.advance(id, status, p); } catch (e) { throw new ApiError(422, (e as Error).message); }
    },
    /** Driver: a street hail (passenger with no account). The meter starts now, where the driver is. */
    startStreetHail(req: { pickup: LatLng; pickup_address?: string; passengers?: number }): Promise<LiveTrip> {
      if (demo) return Promise.reject(new ApiError(501, 'demo_mode'));
      return call('/v1/drivers/me/street-hails', { method: 'POST', body: JSON.stringify(req) });
    },
    /** Driver: destination and stops of a street hail (null destination = none). */
    setStreetHailRoute(id: string, route: { dropoff: LatLng | null; dropoff_address?: string | null; stops: { lat: number; lng: number; address?: string | null }[] }): Promise<LiveTrip> {
      return call(`/v1/trips/${id}/street-hail/route`, { method: 'PUT', body: JSON.stringify(route) });
    },
    /** Driver: how a street hail is paid, with the pay page link and its QR code (poll while the passenger pays). */
    streetHail(id: string): Promise<StreetHailPayment> {
      return call(`/v1/trips/${id}/street-hail`);
    },
    /** Driver: the passenger paid cash after all (closes the card page). */
    streetHailCash(id: string, collectedCents?: number): Promise<StreetHailPayment> {
      return call(`/v1/trips/${id}/street-hail/cash`, { method: 'POST', body: JSON.stringify(collectedCents != null ? { collected_cents: collectedCents } : {}) });
    },
    /** Driver: sends the paid street hail's receipt to an email address or a mobile number. */
    sendStreetHailReceipt(id: string, contact: string, lang: 'fr' | 'en'): Promise<{ sent: true }> {
      return call(`/v1/trips/${id}/street-hail/receipt`, { method: 'POST', body: JSON.stringify({ contact, lang }) });
    },
    /** Courier: upload the photo of the parcel (at the pickup once arrived, or at the drop-off); pass the key to updateTripStatus. */
    async uploadProofPhoto(tripId: string, file: LocalFile): Promise<{ storage_key: string }> {
      if (demo) return { storage_key: `pod/${tripId}/demo.jpg` };
      const up = await call<DocumentUpload>(`/v1/trips/${tripId}/proof-photo/upload-url`, {
        method: 'POST', body: JSON.stringify({ content_type: file.content_type }),
      });
      const blob = await (await f(file.uri)).blob();
      if (blob.size > up.max_bytes) throw new ApiError(413, 'file_too_large');
      const target = up.url.startsWith('/') ? `${base}${up.url}` : up.url;
      const res = await f(target, { method: up.method, headers: up.headers, body: blob });
      if (!res.ok) throw new ApiError(res.status, 'upload_failed');
      return { storage_key: up.storage_key };
    },
    /** Sender or courier: the pickup and drop-off confirmations, with short-lived photo links. */
    async deliveryProof(tripId: string): Promise<DeliveryProof> {
      if (demo) { try { return demoLive!.proof(tripId); } catch (e) { throw new ApiError(404, (e as Error).message); } }
      const p = await call<DeliveryProof>(`/v1/trips/${tripId}/proof`);
      const full = (u?: string | null) => (u && u.startsWith('/') ? `${base}${u}` : u ?? null);
      return { ...p, photo_url: full(p.photo_url), pickup_photo_url: full(p.pickup_photo_url) };
    },
    /** Sender: what is inside, and that nothing in it is prohibited, before handing the parcel to the courier. */
    async confirmParcel(tripId: string, contents: string): Promise<LiveTrip> {
      if (demo) { try { return demoLive!.confirmParcel(tripId, contents); } catch (e) { throw new ApiError(409, (e as Error).message); } }
      return call(`/v1/trips/${tripId}/parcel/confirm`, { method: 'POST', body: JSON.stringify({ contents, declared: true }) });
    },
    /** Sender: a new tracking link; the previous one stops working. */
    newTrackingLink(tripId: string): Promise<{ tracking_url: string; tracking_token: string }> {
      if (demo) return Promise.resolve({ tracking_url: `/track/${tripId}`, tracking_token: tripId });
      return call(`/v1/trips/${tripId}/tracking-link`, { method: 'POST', body: '{}' });
    },
    /** Public tracking page data. No sign-in needed. */
    async track(token: string): Promise<TrackingView> {
      if (demo) { try { return demoLive!.track(token); } catch (e) { throw new ApiError(404, (e as Error).message); } }
      const res = await f(`${base}/v1/track/${encodeURIComponent(token)}`);
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new ApiError(res.status, body.error ?? 'request_failed');
      return body as TrackingView;
    },
    /** Driver: position update over HTTP, for background location when the socket is closed. */
    sendLocation(at: LatLng): Promise<{ ok: true }> {
      return demo ? Promise.resolve({ ok: true }) : call('/v1/drivers/me/location', { method: 'POST', body: JSON.stringify(at) });
    },
    /** Driver: a batch of fixes from the background location task (oldest first). */
    sendLocations(fixes: LocationFix[]): Promise<{ ok: true }> {
      if (demo || !fixes.length) return Promise.resolve({ ok: true });
      return call('/v1/drivers/me/location', { method: 'POST', body: JSON.stringify({ locations: fixes.slice(-100) }) });
    },
    /** Driver's path so far on a trip (rider or that trip's driver). */
    tripPath(id: string): Promise<{ trip_id: string; points: (LatLng & { at: number })[] }> {
      return demo ? Promise.resolve({ trip_id: id, points: [] }) : call(`/v1/trips/${id}/path`);
    },
    /** Register this device's Expo push token for the signed-in account. */
    registerPushToken(token: string, platform?: 'ios' | 'android' | 'web', offerSound?: OfferSound): Promise<{ ok: true }> {
      return demo ? Promise.resolve({ ok: true }) : call('/v1/push-tokens', { method: 'POST', body: JSON.stringify({ token, platform, offer_sound: offerSound }) });
    },
    /** Stop notifications to this device (notifications turned off in the app). */
    async unregisterPushToken(token: string): Promise<void> {
      if (!demo) await call(`/v1/push-tokens/${encodeURIComponent(token)}`, { method: 'DELETE', body: '{}' });
    },
    /** Open the live feed (offers, trip status, driver position). Demo mode simulates it. */
    live(role: 'driver' | 'rider', h: LiveHandlers): LiveConnection {
      if (demoLive) return demoLive.connect({ ...h, role });
      // A fresh access token on every (re)connect; the socket keeps working after it expires.
      const getToken = async () => {
        let session = await store.load();
        if (session && session.expires_at - Date.now() < 30_000) session = (await refresh()) ?? null;
        return session?.access_token;
      };
      return connectLive({ baseUrl: base!, role, getToken, ...h });
    },
    /** New drivers pick a class once; the account then waits for review. */
    createDriver(p: { driver_class: DriverProfile['driver_class']; vehicle_type?: string; passenger_seats?: number }): Promise<DriverProfile> {
      return demo ? Promise.resolve({ ...demoDriver, driver_class: p.driver_class, passenger_seats: p.passenger_seats ?? null }) : call('/v1/drivers', { method: 'POST', body: JSON.stringify(p) });
    },
    /** Driver: passenger seats of a van / 6+ seat vehicle (null = standard car), for larger parties. */
    setSeats(passenger_seats: number | null): Promise<{ passenger_seats: number | null }> {
      if (demo) { demoDriver.passenger_seats = passenger_seats; return Promise.resolve({ passenger_seats }); }
      return call('/v1/drivers/me/seats', { method: 'POST', body: JSON.stringify({ passenger_seats }) });
    },
    /** Driver: Preferences (accept cash, minimum customer rating, pets, extra cargo). Only the fields given change. */
    setPreferences(p: Partial<DriverPreferences>): Promise<DriverPreferences> {
      if (demo) { Object.assign(demoDriver, p); return Promise.resolve({ accept_cash: demoDriver.accept_cash ?? true, min_rider_rating: demoDriver.min_rider_rating ?? null, accept_pets: demoDriver.accept_pets ?? true, accept_extra_cargo: demoDriver.accept_extra_cargo ?? true, max_pet_size: demoDriver.max_pet_size ?? 'large' }); }
      return call('/v1/drivers/me/preferences', { method: 'PUT', body: JSON.stringify(p) });
    },
    /** Driver: home address (Menu > Settings). */
    homeAddress(): Promise<{ address: HomeAddress | null }> {
      return demo ? Promise.resolve({ address: demoAddress }) : call('/v1/drivers/me/address');
    },
    setHomeAddress(address: HomeAddress): Promise<{ address: HomeAddress }> {
      if (demo) { demoAddress = address; return Promise.resolve({ address }); }
      return call('/v1/drivers/me/address', { method: 'PUT', body: JSON.stringify(address) });
    },
    getDriver(): Promise<DriverProfile> {
      return demo ? Promise.resolve({ ...demoDriver }) : call('/v1/drivers/me');
    },
    /** Places where taxi pickups are switched off for now (TAXI_CLOSED_AREAS, e.g. CA-ON-OTTAWA). */
    taxiClosedAreas(): Promise<{ closed: string[] }> {
      return demo ? Promise.resolve({ closed: ['CA-ON-OTTAWA'] }) : call('/v1/taxi/closed-areas');
    },
    /** Driver: is everything in place to receive ride offers (approval, inspection, permits, GPS, connection)? */
    async readiness(): Promise<DriverReadiness> {
      if (demo) return { ready: true, checks: { approved: true, online: true, taxi_approved: true, inspection: true, permits: true, connected: true, gps: true }, seen_sec_ago: 0 };
      return call('/v1/drivers/me/readiness');
    },
    async setMode(mode: DriverMode): Promise<{ active_mode: DriverMode }> {
      if (!demo) return call('/v1/drivers/me/mode', { method: 'POST', body: JSON.stringify({ mode }) });
      if ((mode === 'taxi' || mode === 'both') && !demoDriver.can_drive_taxi) {
        throw new ApiError(403, demoDriver.driver_class === 'delivery_only' ? 'taxi_not_permitted' : 'taxi_not_approved');
      }
      const block = (mode === 'taxi' || mode === 'both') ? demoInspection.taxiBlock() : null;
      if (block) throw new ApiError(403, block);
      demoDriver.active_mode = mode;
      demoLive!.driverOnline(mode);
      return { active_mode: mode };
    },
    onboardingSchema(at: LatLng, driverClass: DriverProfile['driver_class']): Promise<OnboardingSchema> {
      return call(`/v1/onboarding/schema?lat=${at.lat}&lng=${at.lng}&class=${driverClass}`);
    },
    submitOnboarding(at: LatLng, driverClass: DriverProfile['driver_class'], values: Record<string, SubmissionValue>): Promise<{ errors: FieldError[] }> {
      return call('/v1/onboarding/submissions', { method: 'POST', body: JSON.stringify({ ...at, class: driverClass, values }) });
    },
    /** Uploads a document photo or PDF straight to private storage and returns its storage key. */
    async uploadDocument(fieldKey: string, file: LocalFile): Promise<{ storage_key: string }> {
      if (demo) return { storage_key: `demo/${fieldKey}/${Date.now()}` };
      const up = await call<DocumentUpload>('/v1/drivers/me/documents/upload-url', {
        method: 'POST', body: JSON.stringify({ field_key: fieldKey, content_type: file.content_type }),
      });
      const blob = await (await f(file.uri)).blob();
      if (blob.size > up.max_bytes) throw new ApiError(413, 'file_too_large');
      const target = up.url.startsWith('/') ? `${base}${up.url}` : up.url; // local dev store is served by the API
      const res = await f(target, { method: up.method, headers: up.headers, body: blob });
      if (!res.ok) throw new ApiError(res.status, 'upload_failed');
      return { storage_key: up.storage_key };
    },
    /** Driver: daily vehicle inspection (Pro Taxi): checklist, status and certificate preview. */
    inspection(): Promise<InspectionForm> {
      return demo ? Promise.resolve(demoInspection.form()) : call('/v1/drivers/me/inspection');
    },
    /** Driver: sign the certification (or a defect report). Only while offline or in parcel mode. */
    signInspection(b: InspectionSubmission): Promise<InspectionSigned> {
      if (demo) return Promise.resolve().then(() => demoInspection.sign(b));
      return call('/v1/drivers/me/inspection', { method: 'POST', body: JSON.stringify(b) });
    },
    /** Driver: the car on the répondant's register (needed for Quebec rides) and the licence file number. */
    myVehicle(): Promise<{ vehicle: DriverVehicle | null; licence_file_number: string | null }> {
      return demo ? Promise.resolve({ vehicle: null, licence_file_number: null }) : call('/v1/drivers/me/vehicle');
    },
    saveVehicle(v: VehicleInput): Promise<{ vehicle: DriverVehicle; licence_file_number: string | null }> {
      if (demo) return Promise.resolve({ vehicle: { id: 'demo', owner_contact: null, owner_identifier: null, registration_record_number: null, odometer_km: null, category: 'sedan', has_taximeter: false, has_domelight: false, low_emission: false, status: 'pending', registered_at: null, struck_off_at: null, ...v }, licence_file_number: v.licence_file_number ?? null });
      return call('/v1/drivers/me/vehicle', { method: 'PUT', body: JSON.stringify(v) });
    },
    myDocuments(): Promise<DriverDocument[]> {
      return demo ? Promise.resolve([]) : call('/v1/drivers/me/documents');
    },
    payments: {
      config(): Promise<PaymentsConfig> {
        return demo ? Promise.resolve({ enabled: true, provider: 'fake', publishable_key: null }) : call('/v1/payments/config');
      },
      /** Rider: secrets for the card form. */
      setup(account?: StripeAccountKey): Promise<CardSetup> {
        if (demo) return Promise.resolve({ provider: 'fake', publishable_key: null, customer_id: 'cus_demo', setup_intent_client_secret: 'seti_demo_secret', customer_session_client_secret: null });
        return call(`/v1/payments/setup${accountQs(account)}`, { method: 'POST', body: '{}' });
      },
      /** Saved cards in one Stripe account (default: the main one). */
      cards(account?: StripeAccountKey): Promise<SavedCard[]> {
        return demo ? Promise.resolve(demoCards.map((c) => ({ ...c }))) : call(`/v1/payments/methods${accountQs(account)}`);
      },
      setDefault(id: string, account?: StripeAccountKey): Promise<SavedCard[]> {
        if (demo) { demoCards.forEach((c) => { c.is_default = c.id === id; }); return Promise.resolve(demoCards.map((c) => ({ ...c }))); }
        return call(`/v1/payments/methods/${encodeURIComponent(id)}/default${accountQs(account)}`, { method: 'POST', body: '{}' });
      },
      remove(id: string, account?: StripeAccountKey): Promise<SavedCard[]> {
        if (demo) {
          demoCards.splice(0, demoCards.length, ...demoCards.filter((c) => c.id !== id));
          if (demoCards.length && !demoCards.some((c) => c.is_default)) demoCards.at(-1)!.is_default = true;
          return Promise.resolve(demoCards.map((c) => ({ ...c })));
        }
        return call(`/v1/payments/methods/${encodeURIComponent(id)}${accountQs(account)}`, { method: 'DELETE' });
      },
      /** Development (fake provider or demo mode): adds a test card without the native card form. */
      addTestCard(payment_method = 'pm_card_visa', account?: StripeAccountKey): Promise<SavedCard[]> {
        if (demo) {
          demoCards.forEach((c) => { c.is_default = false; });
          demoCards.push({ id: `pm_demo_${Date.now()}`, brand: 'visa', last4: '4242', exp_month: 12, exp_year: 2030, is_default: true });
          return Promise.resolve(demoCards.map((c) => ({ ...c })));
        }
        return call('/v1/payments/methods/test-card', { method: 'POST', body: JSON.stringify({ payment_method, ...(account ? { account } : {}) }) });
      },
      /** Rider: after finishing 3-D Secure, checks the hold and starts the driver search. */
      confirmTrip(tripId: string): Promise<TripPayment> {
        return demo ? Promise.resolve({ status: 'authorized', amount_cents: 0 }) : call(`/v1/trips/${tripId}/payment/confirm`, { method: 'POST', body: '{}' });
      },
      tip(tripId: string, amount_cents: number): Promise<TripPayment> {
        return demo ? Promise.resolve({ status: 'captured', amount_cents }) : call(`/v1/trips/${tripId}/tip`, { method: 'POST', body: JSON.stringify({ amount_cents }) });
      },
      receipt(tripId: string): Promise<Receipt> {
        return call(`/v1/trips/${tripId}/receipt`);
      },
      /** Driver: earnings of today, this week and this month, taxi rides and deliveries apart. */
      earnings(): Promise<DriverEarnings> {
        if (demo) {
          const p = (trips: number, card_cents: number, cash_cents: number): EarningsPeriod => ({ trips, card_cents, cash_cents });
          return Promise.resolve({ separate_accounts: true, services: [
            { service: 'taxi', stripe_account: 'taxi', account_label: null, today: p(4, 6120, 1850), week: p(23, 35480, 9200), month: p(61, 92750, 24100), sent_cents: 81300, held_cents: 0 },
            { service: 'parcel', stripe_account: 'parcel', account_label: null, today: p(2, 1840, 0), week: p(9, 8260, 0), month: p(17, 15420, 0), sent_cents: 12600, held_cents: 0 },
          ], totals: {
            today: { online_seconds: 4 * 3600 + 20 * 60, fare_breakdown: { customer_cents: 12900, driver_cents: 9810, fee_cents: 2450, tax_cents: 640, other_cents: 0 } },
            week: { online_seconds: 31 * 3600 + 5 * 60, fare_breakdown: { customer_cents: 70100, driver_cents: 52940, fee_cents: 13100, tax_cents: 3520, other_cents: 540 } },
            month: { online_seconds: 118 * 3600, fare_breakdown: { customer_cents: 175200, driver_cents: 132270, fee_cents: 32800, tax_cents: 8790, other_cents: 1340 } },
          } });
        }
        return call('/v1/drivers/me/earnings');
      },
      /** Driver: one day, week, month or year (date = any day in it, YYYY-MM-DD; default today). */
      earningsReport(period: EarningsPeriodName, date?: string): Promise<EarningsReport> {
        return demo ? Promise.resolve(demoEarnings(period, date)) : call(`/v1/drivers/me/earnings/period?period=${period}${date ? `&date=${date}` : ''}`);
      },
      /** Driver: one past ride in full (customer, times, route, how the pay was worked out). */
      tripDetail(id: string): Promise<DriverTripDetail> {
        return demo ? Promise.resolve(demoTripDetail(id)) : call(`/v1/drivers/me/trips/${id}`);
      },
      /** Driver: the last 7 days day by day and the latest finished trips (before = ISO time, to load older ones). */
      trips(opts: { limit?: number; before?: string } = {}): Promise<DriverTrips> {
        if (demo) {
          const now = Date.now();
          const day = (i: number) => new Date(now - (6 - i) * 86_400_000).toISOString().slice(0, 10);
          const cents = [8450, 0, 12300, 9900, 15200, 4300, 7970];
          return Promise.resolve({
            days: cents.map((c, i) => ({ day: day(i), trips: Math.round(c / 1700), card_cents: Math.round(c * 0.75), cash_cents: Math.round(c * 0.25) })),
            trips: demoDriverTrips(),
          });
        }
        const q = new URLSearchParams();
        if (opts.limit) q.set('limit', String(opts.limit));
        if (opts.before) q.set('before', opts.before);
        const qs = q.toString();
        return call(`/v1/drivers/me/trips${qs ? `?${qs}` : ''}`);
      },
      /** Driver: payout account and earnings status. */
      payouts(account?: StripeAccountKey): Promise<PayoutStatus> {
        if (demo) return Promise.resolve({ account: null, ready: false, held_cents: 0, sent_cents: 0 });
        return call(`/v1/drivers/me/payouts${accountQs(account)}`);
      },
      /** Driver: one-time Stripe link to add a bank account and verify identity (on one Stripe account). */
      payoutOnboarding(account?: StripeAccountKey): Promise<{ url: string }> {
        return call(`/v1/drivers/me/payouts/onboarding${accountQs(account)}`, { method: 'POST', body: '{}' });
      },
      /** Driver: re-reads the payout accounts after coming back from Stripe. */
      refreshPayouts(account?: StripeAccountKey): Promise<PayoutStatus> {
        return demo ? Promise.resolve({ account: null, ready: false, held_cents: 0, sent_cents: 0 }) : call(`/v1/drivers/me/payouts/refresh${accountQs(account)}`, { method: 'POST', body: '{}' });
      },
      /** Driver: one-time link to their Stripe Express dashboard (payout history, bank details). */
      payoutDashboard(account?: StripeAccountKey): Promise<{ url: string }> {
        return call(`/v1/drivers/me/payouts/dashboard${accountQs(account)}`, { method: 'POST', body: '{}' });
      },
      setTaxNumbers(p: { gst_hst_number?: string | null; qst_number?: string | null }): Promise<{ gst_hst_number: string | null; qst_number: string | null }> {
        return demo ? Promise.resolve({ gst_hst_number: p.gst_hst_number ?? null, qst_number: p.qst_number ?? null }) : call('/v1/drivers/me/tax-numbers', { method: 'PUT', body: JSON.stringify(p) });
      },
    },
    admin: {
      /** Operations checks (database, stuck trips, Quebec billing backlog, background jobs, errors). */
      ops: (): Promise<OpsReport> => demo
        ? Promise.resolve({ ok: true, status: 'ok' as const, at: new Date().toISOString(), checks: [{ name: 'database', status: 'ok' as const, value: 3, detail: 'ms for SELECT 1' }] })
        : call('/v1/admin/ops'),
      tariffs: (): Promise<TariffRow[]> => call('/v1/admin/tariffs'),
      /** Driver accounts, newest first. A driver can go online only once approved. */
      drivers: (status?: DriverAccountStatus): Promise<AdminDriver[]> => call(`/v1/admin/drivers${status ? `?status=${status}` : ''}`),
      /** Drivers and customers with a low average, and recent ratings both ways: under 5 stars, 1-2 (low) or 3-4 (mid). */
      ratings: (stars: 'all' | 'low' | 'mid' = 'all') => call<AdminRatings>(`/v1/admin/ratings?stars=${stars}`),
      /** The reasons people choose from under 5 stars; admins replace a whole list (order = display order, no id = new). */
      ratingReasons: () => call<Record<RatedSide, RatingReason[]> & { max: number }>('/v1/admin/rating-reasons'),
      setRatingReasons: (rated: RatedSide, reasons: (RatingReasonText & { id?: string })[]) =>
        call<{ reasons: RatingReason[] }>(`/v1/admin/rating-reasons/${rated}`, { method: 'PUT', body: JSON.stringify({ reasons }) }),
      /** Reports about rides, from riders and drivers. active = open and in review. */
      tripReports: (status: 'active' | 'resolved' | 'all' = 'active') => call<{ reports: AdminTripReport[]; open: number }>(`/v1/admin/trip-reports?status=${status}`),
      updateTripReport: (id: string, patch: { status?: ReportStatus; note?: string | null }) =>
        call<{ id: string; status: ReportStatus; staff_note: string | null; handled_at: string }>(`/v1/admin/trip-reports/${id}`, { method: 'PATCH', body: JSON.stringify(patch) }),
      /** The driver's photo riders see (admins only): base64 JPEG, or null to remove it. */
      setDriverPhoto: (id: string, image: string | null) =>
        call<{ photo_url: string | null }>(`/v1/admin/drivers/${id}/photo`, image ? { method: 'PUT', body: JSON.stringify({ image }) } : { method: 'DELETE', body: '{}' }),
      /** One driver: account, documents, car, trips and money over 30 days. */
      driver: (id: string) => call<AdminDriverProfile>(`/v1/admin/drivers/${id}`),
      /** Blocks sign-in and ends every session of this person (admins only). */
      disableUser: (userId: string, reason: string) => call<{ id: string; disabled_at: string | null }>(`/v1/admin/users/${userId}/disable`, { method: 'POST', body: JSON.stringify({ reason }) }),
      enableUser: (userId: string) => call<{ id: string; disabled_at: string | null }>(`/v1/admin/users/${userId}/enable`, { method: 'POST', body: '{}' }),
      /** Deletes the account for a request made outside the app (admins only). 409 cannot_delete_yet lists blockers. */
      deleteUser: (userId: string, opts: { ignore_unpaid_payouts?: boolean } = {}) => call<Record<string, unknown>>(`/v1/admin/users/${userId}/delete`, { method: 'POST', body: JSON.stringify(opts) }),
      staff: () => call<StaffMember[]>('/v1/admin/staff'),
      /** Live map: drivers online and open trips (poll every few seconds). */
      live: () => call<AdminLive>('/v1/admin/live'),
      /**
       * Super admins: gives portal access with a username and a temporary password (typed in `password`, or
       * generated and returned once as `temporary_password`). Email is optional.
       */
      addStaff: (username: string, staff_role: StaffRole, extra: { full_name?: string; email?: string; password?: string } = {}) =>
        call<StaffPasswordResult>('/v1/admin/staff', { method: 'POST', body: JSON.stringify({ username, staff_role, ...extra }) }),
      /** Super admins: change a staff member's role, username or name (a new role signs them out). */
      updateStaff: (userId: string, patch: { staff_role?: StaffRole; username?: string; full_name?: string }) =>
        call<StaffMember>(`/v1/admin/staff/${userId}`, { method: 'PATCH', body: JSON.stringify(patch) }),
      /** Super admins: new temporary password for a staff member (unlocks them, signs them out everywhere). */
      resetStaffPassword: (userId: string, password?: string) =>
        call<StaffPasswordResult>(`/v1/admin/staff/${userId}/password`, { method: 'POST', body: JSON.stringify(password ? { password } : {}) }),
      removeStaff: (userId: string) => call<{ ok: true }>(`/v1/admin/staff/${userId}`, { method: 'DELETE', body: '{}' }),
      /** Approve (needs every document reviewed and at least one verified) or suspend (takes them offline). */
      /** `testDriver`: super admin only, approve without the document review (test driver). */
      setDriverStatus: (id: string, status: 'approved' | 'suspended', reason?: string, testDriver?: boolean) =>
        call<{ id: string; status: DriverAccountStatus; active_mode: string; taxi_approved: boolean; test_driver: boolean }>(`/v1/admin/drivers/${id}/status`, {
          method: 'POST', body: JSON.stringify({ status, ...(reason ? { reason } : {}), ...(testDriver ? { test_driver: true } : {}) }),
        }),
      /** Daily vehicle inspection: drivers who can't take taxi rides for lack of a valid one, recent defect reports. */
      inspections: () => call<AdminInspectionList>('/v1/admin/inspections'),
      inspection: (id: string) => call<InspectionRecord>(`/v1/admin/inspections/${id}`),
      /** Staff follow-up on a defect report (seen, what was done). */
      reviewInspection: (id: string, note?: string) =>
        call<{ inspection_id: string; note: string | null; reviewed_at: string }>(`/v1/admin/inspections/${id}/review`, { method: 'POST', body: JSON.stringify(note ? { note } : {}) }),
      driverInspections: (id: string) => call<DriverInspections>(`/v1/admin/drivers/${id}/inspections`),
      /** A staff note on a driver (kept in their audit trail, never shown to the driver). */
      addDriverNote: (id: string, note: string) => call<DriverEvent>(`/v1/admin/drivers/${id}/notes`, { method: 'POST', body: JSON.stringify({ note }) }),
      /** Admins: correct a driver's profile, before or after approval (kept in their history). */
      updateDriverProfile: (id: string, patch: DriverProfilePatch) =>
        call<{ unchanged: boolean; changed: string[] }>(`/v1/admin/drivers/${id}/profile`, { method: 'PATCH', body: JSON.stringify(patch) }),
      /** Admins: enter or correct a driver's car (kept in their history). */
      updateDriverVehicle: (id: string, vehicle: StaffVehicleInput) =>
        call<{ vehicle: DriverVehicle } | { unchanged: true; changed: [] }>(`/v1/admin/drivers/${id}/vehicle`, { method: 'PUT', body: JSON.stringify(vehicle) }),
      pendingPermits: (): Promise<PendingPermit[]> => call('/v1/admin/permits?status=pending'),
      verifyPermit: (id: string, decision: 'verified' | 'rejected', extra: { expires_at?: string; note?: string } = {}) =>
        call<{ id: string; verified_status: string; taxi_unlocked: boolean }>(`/v1/admin/permits/${id}/verify`, { method: 'POST', body: JSON.stringify({ decision, ...extra }) }),
      /** Short-lived link to view a permit's document. */
      permitDocument: (id: string) =>
        call<{ url: string; expires_at: string; content_type: string | null }>(`/v1/admin/permits/${id}/document`),
      /** Support: find trips (newest first). Pass next_before back as `before` for the next page. */
      trips: (f: AdminTripSearch = {}) => {
        const qs = Object.entries(f).filter(([, v]) => v !== undefined && v !== '' && v !== false)
          .map(([k, v]) => `${k}=${encodeURIComponent(v === true ? '1' : String(v))}`).join('&');
        return call<{ trips: AdminTripRow[]; next_before: string | null }>(`/v1/admin/trips${qs ? `?${qs}` : ''}`);
      },
      /** Support: one trip with rider, driver, car, meter check and trail summary. */
      trip: (id: string) => call<AdminTripDetail>(`/v1/admin/trips/${id}`),
      /** Manual dispatch: drivers online who could take the trip, nearest first. */
      dispatchCandidates: (tripId: string) => call<{ trip_id: string; drivers: DispatchCandidate[] }>(`/v1/admin/trips/${tripId}/candidates`),
      /** Give the trip to this driver (call them first: it appears in their app at once). */
      assignTrip: (tripId: string, driver_id: string, reason?: string) =>
        call<{ trip_id: string; status: TripStatusName; driver_id: string | null }>(`/v1/admin/trips/${tripId}/assign`, { method: 'POST', body: JSON.stringify({ driver_id, reason }) }),
      /** Drop the current driver (if any) and search again without them. */
      redispatchTrip: (tripId: string, reason?: string) =>
        call<{ trip_id: string; status: TripStatusName; driver_id: string | null }>(`/v1/admin/trips/${tripId}/redispatch`, { method: 'POST', body: JSON.stringify({ reason }) }),
      /** Booked rides, upcoming first (and those dispatched in the last hours). */
      scheduled: (days = 30) => call<{ trips: AdminScheduledTrip[] }>(`/v1/admin/scheduled?days=${days}`),
      /** Book a ride for later for a rider (by their phone): pickup time, or arrive_by. */
      bookScheduled: (p: { rider_phone: string; pickup: LatLng; dropoff: LatLng; pickup_address?: string; dropoff_address?: string; scheduled_for: string; passengers?: number; reason?: string }) =>
        call<Trip>('/v1/admin/scheduled', { method: 'POST', body: JSON.stringify(p) }),
      rescheduleTrip: (tripId: string, scheduled_for: string, reason?: string) =>
        call<{ trip_id: string; scheduled_for: string }>(`/v1/admin/scheduled/${tripId}`, { method: 'PATCH', body: JSON.stringify({ scheduled_for, reason }) }),
      /** Pick the driver ahead of time (null clears it). They get the ride at dispatch time if they can take it then. */
      preassignTrip: (tripId: string, driver_id: string | null, reason?: string) =>
        call<{ trip_id: string; preassigned_driver_id: string | null }>(`/v1/admin/scheduled/${tripId}/preassign`, { method: 'POST', body: JSON.stringify({ driver_id, reason }) }),
      dispatchNow: (tripId: string, reason?: string) =>
        call<{ trip_id: string; result: string; status: TripStatusName; driver_id: string | null }>(`/v1/admin/scheduled/${tripId}/dispatch-now`, { method: 'POST', body: JSON.stringify({ reason }) }),
      /** Cancel for the rider before pickup; the card hold is released. */
      cancelTrip: (tripId: string, reason: string) =>
        call<{ trip_id: string; status: TripStatusName; driver_id: string | null }>(`/v1/admin/trips/${tripId}/cancel`, { method: 'POST', body: JSON.stringify({ reason }) }),
      /** Support: people by phone (as typed), email, name or id. */
      people: (q: string) => call<AdminPerson[]>(`/v1/admin/riders?q=${encodeURIComponent(q)}`),
      /** Customers list: everyone, taxi riders or delivery clients, optionally narrowed by a search. */
      customers: (p: { service?: 'taxi' | 'parcel'; q?: string } = {}) => {
        const qs = new URLSearchParams();
        if (p.service) qs.set('service', p.service);
        if (p.q && p.q.trim().length >= 2) qs.set('q', p.q.trim());
        const s = qs.toString();
        return call<AdminPerson[]>(`/v1/admin/riders${s ? `?${s}` : ''}`);
      },
      /** Trips with an open card dispute (chargeback). */
      disputes: () => call<AdminTripRow[]>('/v1/admin/disputes'),
      /** Payments, driver transfers and refunds of one trip. */
      tripPayments: (tripId: string) => call<AdminTripPayments>(`/v1/admin/trips/${tripId}/payments`),
      /** Refund to the rider's card. Omit amount for everything left; reverse_driver takes the same share back from the driver. */
      refund: (tripId: string, p: { kind?: 'fare' | 'tip'; amount_cents?: number; reason: string; reverse_driver?: boolean }) =>
        call<{ id: string; amount_cents: number; reversal_cents: number; status: string }>(`/v1/admin/trips/${tripId}/refunds`, { method: 'POST', body: JSON.stringify(p) }),
      receipt: (tripId: string) => call<Receipt>(`/v1/trips/${tripId}/receipt`),
      retryPayouts: () => call<{ retried: number }>('/v1/admin/payouts/retry', { method: 'POST', body: '{}' }),
      /** Cars on the register: pending (waiting for verification), registered, struck off. */
      vehicles: (status?: DriverVehicle['status']) =>
        call<({ vehicle: DriverVehicle; driver_id: string | null; driver_name: string | null; licence_file_number: string | null })[]>(`/v1/admin/vehicles${status ? `?status=${status}` : ''}`),
      verifyVehicle: (id: string) => call<{ vehicle: DriverVehicle }>(`/v1/admin/vehicles/${id}/verify`, { method: 'POST', body: '{}' }),
      strikeOffVehicle: (id: string) => call<{ vehicle: DriverVehicle }>(`/v1/admin/vehicles/${id}/strike-off`, { method: 'POST', body: '{}' }),
      /** Quebec reports (CTQ, SAAQ, Revenu Québec). period: '2026-Q4' or '2026-11' (not needed for the registers). */
      quebecReport: (kind: QuebecReportKind, period?: string) =>
        call<QuebecReport>(`/v1/admin/quebec/reports/${kind}${period ? `?period=${encodeURIComponent(period)}` : ''}`),
      quebecBilling: () => call<QuebecBillingStatus>('/v1/admin/quebec/billing'),
      retryQuebecBilling: () => call<{ retried: number }>('/v1/admin/quebec/billing/retry', { method: 'POST', body: '{}' }),
      /** Each market's brand, operator and TransPo fee in force. */
      markets: () => call<AdminMarkets>('/v1/admin/markets'),
      /** Change a market's fees, brand, receipt or GST/QST mode (a new version; logged). */
      updateMarket: (market: string, patch: MarketPatch) =>
        call<{ id: string; version: number; unchanged?: boolean; changed?: string[] }>(`/v1/admin/markets/${encodeURIComponent(market)}`, { method: 'PUT', body: JSON.stringify(patch) }),
      /** Start a market for a jurisdiction (TransPo brand, default fee). */
      createMarket: (jurisdiction_code: string, reason?: string) =>
        call<{ id: string; version: number }>('/v1/admin/markets', { method: 'POST', body: JSON.stringify({ jurisdiction_code, reason }) }),
      /** Every taxi and delivery operator, with the markets it runs. */
      operators: () => call<AdminOperators>('/v1/admin/operators'),
      /** Add an operator (legal name, address, GST/QST, logo, services, markets). */
      createOperator: (o: OperatorInput) => call<OperatorSettings>('/v1/admin/operators', { method: 'POST', body: JSON.stringify(o) }),
      updateOperator: (code: string, o: (Omit<OperatorSettings, 'code'> | OperatorInput) & { reason?: string }) =>
        call<OperatorSettings>(`/v1/admin/operators/${encodeURIComponent(code)}`, { method: 'PUT', body: JSON.stringify(o) }),
      /** New version of a tariff from now on (taxi meter / parcel price). */
      updateTariff: (id: string, t: TariffPatch) =>
        call<{ id: string; version: number; unchanged?: boolean }>(`/v1/admin/tariffs/${id}`, { method: 'PUT', body: JSON.stringify(t) }),
      setDriverTaxRemitter: (driverId: string, tax_remitter: TaxRemitterMode | null, reason?: string) =>
        call<{ id: string; tax_remitter: TaxRemitterMode | null }>(`/v1/admin/drivers/${driverId}/tax-remitter`, { method: 'PUT', body: JSON.stringify({ tax_remitter, reason }) }),
      /** Who changed which setting, when (newest first). */
      settingsChanges: (opts: { target?: string; area?: string; limit?: number } = {}) => {
        const q = new URLSearchParams(Object.entries(opts).filter(([, v]) => v != null).map(([k, v]) => [k, String(v)]));
        return call<{ changes: SettingsChange[] }>(`/v1/admin/settings/changes${q.size ? `?${q}` : ''}`);
      },
      /** New fee amounts for a market (rate is a fraction, e.g. 0.10). Trips already booked keep theirs. */
      setMarketFees: (market: string, fees: { taxi: FeeRule; parcel: FeeRule }) =>
        call<{ id: string; version: number }>(`/v1/admin/markets/${encodeURIComponent(market)}/fees`, { method: 'PUT', body: JSON.stringify(fees) }),
      /** TransPo's fee on paid trips in a period ('2026-12' or '2026-Q4'). */
      /** Local dates, end exclusive (e.g. a Monday to the next Monday). */
      payouts: (from: string, to: string) => call<PayoutReport>(`/v1/admin/reports/payouts?from=${from}&to=${to}`),
      /** Which Stripe account takes which service, and whether its webhooks are set (admin Paramètres). */
      paymentAccounts: () => call<{ enabled: boolean; accounts: StaffPaymentAccount[] }>('/v1/admin/payments/accounts'),
      platformFees: (period: string) => call<PlatformFeeReport>(`/v1/admin/reports/platform-fees?period=${encodeURIComponent(period)}`),
      /** Accounting (Comptabilité): finance staff and admins. */
      accounting: {
        summary: (p: AccountingQuery) => call<AccountingSummary>(`/v1/admin/accounting/summary?${accountingQs(p)}`),
        ledger: (p: AccountingQuery) => call<AccountingLedger>(`/v1/admin/accounting/ledger?${accountingQs(p)}`),
        tax: (p: AccountingQuery) => call<AccountingTax>(`/v1/admin/accounting/tax?${accountingQs(p)}`),
        drivers: (p: AccountingQuery) => call<AccountingDrivers>(`/v1/admin/accounting/drivers?${accountingQs(p)}`),
        statement: (driverId: string, p: AccountingQuery) => call<AccountingStatement>(`/v1/admin/accounting/drivers/${driverId}/statement?${accountingQs(p)}`),
        stripe: (p: AccountingQuery) => call<AccountingStripe>(`/v1/admin/accounting/stripe?${accountingQs(p)}`),
        /** The same report as a CSV file's text (statement: pass the driver in p.driver). */
        csv: async (kind: AccountingCsvKind | 'statement', p: AccountingQuery) => {
          const path = kind === 'statement' ? `drivers/${p.driver}/statement` : kind;
          return (await call<{ csv: string }>(`/v1/admin/accounting/${path}?${accountingQs(p)}&format=csv`)).csv;
        },
      },
      /** Business accounts: companies that order taxis for employees or customers, billed monthly. */
      /** Promo codes: admins create and turn off; the discount never goes over TransPo's fee on a ride. */
      promos: {
        list: () => call<{ promos: AdminPromo[]; batches: AdminPromoBatch[] }>('/v1/admin/promos'),
        create: (b: PromoInput) => call<AdminPromo>('/v1/admin/promos', { method: 'POST', body: JSON.stringify(b) }),
        update: (id: string, b: Partial<Omit<PromoInput, 'code' | 'kind'>>) => call<AdminPromo>(`/v1/admin/promos/${id}`, { method: 'PATCH', body: JSON.stringify(b) }),
        /** Make `count` random unique codes with the same discount; returns them (also as CSV with batchCsv). */
        createBatch: (b: PromoBatchInput) => call<{ batch: { id: string; name: string }; codes: string[] }>('/v1/admin/promo-batches', { method: 'POST', body: JSON.stringify(b) }),
        updateBatch: (id: string, b: { active?: boolean; ends_at?: string | null }) => call<{ id: string; updated: number }>(`/v1/admin/promo-batches/${id}`, { method: 'PATCH', body: JSON.stringify(b) }),
        /** The batch's codes as CSV (code, discount, service, end date, used, active), to email one per person. */
        batchCsv: async (id: string) => (await call<{ csv: string }>(`/v1/admin/promo-batches/${id}/codes?format=csv`)).csv,
      },
      business: {
        list: () => call<{ accounts: AdminBusinessAccount[] }>('/v1/admin/business-accounts'),
        get: (id: string) => call<AdminBusinessAccount & { members_list: BusinessMember[] }>(`/v1/admin/business-accounts/${id}`),
        create: (b: BusinessAccountInput) => call<AdminBusinessAccount>('/v1/admin/business-accounts', { method: 'POST', body: JSON.stringify(b) }),
        update: (id: string, b: Partial<BusinessAccountInput>) => call<AdminBusinessAccount>(`/v1/admin/business-accounts/${id}`, { method: 'PATCH', body: JSON.stringify(b) }),
        addMember: (id: string, who: { phone?: string; email?: string }) =>
          call<{ user_id: string; full_name: string | null }>(`/v1/admin/business-accounts/${id}/members`, { method: 'POST', body: JSON.stringify(who) }),
        removeMember: (id: string, userId: string) => call<void>(`/v1/admin/business-accounts/${id}/members/${userId}`, { method: 'DELETE' }),
        /** The month's invoiced rides and totals (month = 2026-12). */
        invoice: (id: string, month: string) => call<BusinessInvoice>(`/v1/admin/business-accounts/${id}/invoice?month=${month}`),
        invoiceCsv: async (id: string, month: string) => (await call<{ csv: string }>(`/v1/admin/business-accounts/${id}/invoice?month=${month}&format=csv`)).csv,
      },
      /** Resolves a document URL from permitDocument for use in <img>/<a>. */
      absoluteUrl: (url: string) => (url.startsWith('/') ? `${base}${url}` : url),
    },
  };
}

export type TransPoClient = ReturnType<typeof createClient>;

/** Well-known places for quick picks and demo mode. */
export const PLACES: Place[] = GAZETTEER.map((p) => toPlace(p)!).filter(Boolean);

// ----------------------------------------------------------------------------- demo mode
const demoInspection = new DemoInspection((status, code) => new ApiError(status, code));
let demoAddress: HomeAddress | null = null;
const demoDriver: DriverProfile = {
  id: 'demo-driver', driver_class: 'taxi_and_delivery', can_drive_taxi: true, can_deliver_parcel: true,
  active_mode: 'offline', status: 'approved', vehicle_type: 'car',
};


export function demoQuote(req: QuoteRequest): QuoteResponse {
  const j = resolveJurisdiction(req.pickup);
  if (!j) throw new ApiError(422, 'outside_service_area');
  const side = j.side;
  const at = req.requested_at ? new Date(req.requested_at) : new Date();
  const pts = [req.pickup, ...(req.stops ?? []), req.dropoff];
  const distance_m = Math.round(pts.slice(1).reduce((n, b, i) => n + haversineM(pts[i]!, b), 0) * 1.3);
  const duration_s = Math.round((distance_m / 1000 / 30) * 3600);
  const p = presets;
  const chain = side === 'QC'
    ? { codes: j.codes, tariffs: [[], [p.CTQ_DAY, p.CTQ_NIGHT], [p.PARCEL_DAY, p.PARCEL_NIGHT]], tax: [null, p.QC_TAX, null] }
    : { codes: j.codes, tariffs: [[p.OTTAWA_TAXI], [], [p.PARCEL_DAY, p.PARCEL_NIGHT]], tax: [p.OTTAWA_TAX, p.ON_TAX, null] };
  const picked = selectTariff(chain.tariffs, req.service_type, at, 'America/Toronto');
  const express = req.service_type === 'parcel' ? expressSurcharge({ parcel: { express_rate: DEFAULT_EXPRESS_RATE } }) : null;
  const tariff = express ? { ...picked, surcharges: [...picked.surcharges, express] } : picked;
  const tier = req.service_type === 'parcel' && req.parcel ? parcelTier(req.parcel) : null;
  const estimate = priceQuote(tariff, mergeTaxRules(chain.tax), {
    service_type: req.service_type,
    operator_type: req.service_type === 'taxi' ? 'taxi' : (req.operator_type ?? 'ptc'),
    distance_m,
    wait_seconds: 0,
    conditions: [...(req.conditions ?? []).filter((c) => !c.startsWith('parcel_')), ...(tier?.conditions ?? [])],
    tip_rate: req.service_type === 'taxi' ? 0 : req.tip_rate,
  });
  const pricing: TripPricing = req.service_type === 'taxi'
    ? { basis: 'meter', range: meterEstimateRange(estimate), hold_cents: meterHoldCents(estimate) }
    : { basis: 'upfront', hold_cents: estimate.total_cents };
  return {
    brand: side === 'QC' ? DEMO_BRANDS.QC : DEMO_BRANDS.default,
    jurisdiction: chain.codes, route: { distance_m, duration_s }, estimate, pricing,
    ...(tier ? { parcel_tier: { tier: tier.tier, heavy: tier.heavy, upgraded: tier.upgraded } } : {}),
    ...demoSchedule(req as TripRequest, duration_s),
  };
}

/** Demo: the same pickup suggestion and booking window as the API defaults (offers 1 h before, margin 30 min). */
function demoSchedule(req: TripRequest, duration_s: number): { schedule?: ScheduleQuote } {
  if (!req.scheduled_for && !req.arrive_by) return {};
  const MIN = 60_000, five = 5 * MIN;
  const pickup = req.scheduled_for ? new Date(req.scheduled_for).getTime()
    : Math.floor((new Date(req.arrive_by!).getTime() - duration_s * 1000 - 30 * MIN) / five) * five;
  const ahead = pickup - Date.now();
  return {
    schedule: {
      pickup_at: new Date(pickup).toISOString(), arrive_by: req.scheduled_for ? null : req.arrive_by!, trip_min: Math.round(duration_s / 60),
      buffer_min: req.scheduled_for ? null : 30, offers_at: new Date(pickup - 60 * MIN).toISOString(), min_ahead_min: 60, max_days: 30,
      error: ahead < 60 * MIN ? 'scheduled_too_soon' : ahead > 30 * 86_400_000 ? 'scheduled_too_far' : null,
    },
  };
}

const accountQs = (account?: StripeAccountKey) => (account ? `?account=${account}` : '');

function accountingQs(p: AccountingQuery): string {
  return new URLSearchParams(Object.entries(p).filter(([, v]) => v != null && v !== '').map(([k, v]) => [k, String(v)])).toString();
}
