export type ServiceType = 'taxi' | 'parcel';
export type OperatorType = 'taxi' | 'ptc'; // licensed taxicab vs private transportation company (app)

/** One tax line, e.g. GST 5%, QST 9.975%, HST 13%. Rates are decimals. */
export interface TaxComponent {
  code: string;
  rate: number;
}

/** A per-trip regulatory fee such as Quebec's $0.90 redevance. */
export interface RegulatoryFee {
  code: string;
  label: string;
  amount_cents: number;
  service_types: ServiceType[];
  /** If set, the fee only applies to these operator types (e.g. Ottawa PTC accessibility fee). */
  operator_types?: OperatorType[];
  /** Whether sales tax is charged on the fee. Revenu Québec: GST/QST apply to the redevance. */
  taxable: boolean;
  /**
   * Published price of the fee with tax, when the regulator sets one: Quebec's $0.90 redevance is
   * "$1.05, taxes included", a cent more than the tax rounded to the cent. The cent is collected as tax.
   */
  with_tax_cents?: number;
}

export interface TaxRules {
  components: TaxComponent[];
  fees: RegulatoryFee[];
}

export interface Surcharge {
  code: string;
  label: string;
  amount_cents: number;
  /**
   * Percentage surcharge instead of a fixed amount: rate x the pre-tax fare (after demand pricing),
   * e.g. 0.3 for Express parcels. Priced before tax; taxed on top when taxable.
   */
  rate?: number;
  /** Condition key the caller must pass in QuoteInput.conditions, e.g. 'airport_pickup'. */
  applies_when: string;
  taxable: boolean;
  /** Defaults to the tariff's taxes_included. YOW's $5.56 looks HST-inclusive ($4.92 + 13%). */
  taxes_included?: boolean;
}

export interface TariffProfile {
  id: string;
  service_type: ServiceType;
  period: 'day' | 'night' | 'all_day';
  /** Local wall-clock window, inclusive start, inclusive end, 'HH:MM'. Can wrap midnight. */
  window_start: string;
  window_end: string;
  base_fare_cents: number;
  per_km_cents: number;
  per_min_wait_cents: number;
  /** Increment meter (e.g. Ottawa 18c per 86 m). When set, replaces per_km_cents. */
  distance_increment_m?: number | null;
  distance_increment_cents?: number | null;
  min_fare_cents: number;
  multiplier: number;
  max_surge_multiplier: number;
  surcharges: Surcharge[];
  /** True when the published rates already include sales tax (CTQ Quebec tariffs). */
  taxes_included: boolean;
}

export interface QuoteInput {
  service_type: ServiceType;
  operator_type: OperatorType;
  distance_m: number;
  wait_seconds: number;
  /** Requested surge. Clamped to the tariff's max_surge_multiplier. */
  surge_multiplier?: number;
  conditions?: string[];
  /** Tip as a fraction (0.15 = 15%). */
  tip_rate?: number;
  /** What the tip percentage is applied to. Default 'fare_pre_tax'. */
  tip_basis?: 'fare_pre_tax' | 'meter_display' | 'total_with_tax';
  /** Platform commission taken from the driver, fraction of pre-tax fare. Not charged to the rider. */
  platform_fee_rate?: number;
  /** Flat platform fee per paid trip, in cents, on top of the rate. Also taken from the driver's share. */
  platform_fee_flat_cents?: number;
}

export interface QuoteLine {
  code: string;
  label: string;
  amount_cents: number;
}

/** A regulatory fee as charged. `taxes`: the tax collected on it, for fees with a published tax-included price. */
export interface FeeLine extends QuoteLine {
  taxes?: Record<string, number>;
}

export interface Quote {
  currency: 'CAD';
  tariff_id: string;
  /** Meter amount before tax (for tax-included tariffs this is backed out). */
  fare_cents: number;
  surcharges: QuoteLine[];
  fees: FeeLine[];
  taxes: QuoteLine[];
  subtotal_cents: number; // fare + surcharges + fees, before tax
  tax_total_cents: number;
  total_before_tip_cents: number;
  tip_cents: number;
  total_cents: number;
  /** The metered fare alone (tax included on a CTQ meter). The app's meter shows meterShownCents. */
  meter_display_cents: number;
  /** Demand multiplier applied to the fare (always 1 for taxis). */
  surge_multiplier: number;
  driver_payout: {
    /** TransPo's fee on this trip: rate x pre-tax fare + flat amount, never more than the fare and surcharges. */
    platform_fee_cents: number;
    /** The fee rule the trip was priced with, so the final (meter) price applies the same one. */
    platform_fee_rate?: number;
    platform_fee_flat_cents?: number;
    /** Fare + taxable surcharges + tip - platform fee. Taxes and fees are remitted separately. */
    net_to_driver_cents: number;
  };
}
