import type { FeeLine, Quote, QuoteInput, QuoteLine, TariffProfile, TaxRules, TaxComponent } from './types';

/** Round half away from zero to whole cents. Inputs are in (fractional) cents. */
export function roundCents(x: number): number {
  // The epsilon guards against binary float artefacts such as 4.4999999 for 4.5.
  return Math.sign(x) * Math.round(Math.abs(x) + 1e-9);
}

/** Tax added on top of a pre-tax amount, per component. */
export function taxOnTop(preTaxCents: number, components: TaxComponent[]): Map<string, number> {
  const out = new Map<string, number>();
  for (const c of components) out.set(c.code, roundCents(preTaxCents * c.rate));
  return out;
}

/**
 * Split a tax-included amount into pre-tax + per-component taxes, so that the
 * parts always add back to exactly the gross amount (any rounding cent goes to pre-tax).
 */
export function backOutTax(grossCents: number, components: TaxComponent[]): { preTax: number; taxes: Map<string, number> } {
  const totalRate = components.reduce((s, c) => s + c.rate, 0);
  const estimate = roundCents(grossCents / (1 + totalRate));
  const taxes = taxOnTop(estimate, components);
  const taxSum = [...taxes.values()].reduce((s, v) => s + v, 0);
  return { preTax: grossCents - taxSum, taxes };
}

/** Tax on a fee whose tax-included price is published: the rounding difference goes to the last component. */
function feeTaxesTo(amountCents: number, withTaxCents: number, components: TaxComponent[]): Map<string, number> {
  const out = taxOnTop(amountCents, components);
  const last = components[components.length - 1]!.code;
  const diff = withTaxCents - amountCents - [...out.values()].reduce((s, v) => s + v, 0);
  out.set(last, out.get(last)! + diff);
  return out;
}

/** Meter amount (in cents, before multiplier/minimum) for a distance and waiting time. */
export function meterAmount(t: TariffProfile, distanceM: number, waitSeconds: number): number {
  let distanceCents: number;
  if (t.distance_increment_m && t.distance_increment_cents) {
    // Increment meters charge for each started increment (e.g. 18c per 86 m).
    distanceCents = Math.ceil(distanceM / t.distance_increment_m - 1e-9) * t.distance_increment_cents;
  } else {
    distanceCents = (distanceM / 1000) * t.per_km_cents;
  }
  const waitCents = (waitSeconds / 60) * t.per_min_wait_cents;
  return t.base_fare_cents + distanceCents + waitCents;
}

function addInto(target: Map<string, number>, src: Map<string, number>) {
  for (const [k, v] of src) target.set(k, (target.get(k) ?? 0) + v);
}

export function quote(tariff: TariffProfile, taxRules: TaxRules, input: QuoteInput): Quote {
  if (tariff.service_type !== input.service_type) {
    throw new Error(`Tariff ${tariff.id} is for ${tariff.service_type}, not ${input.service_type}`);
  }
  const components = taxRules.components;
  // Taxis never surge (Georges's rule, and the regulated meter); deliveries may, up to the tariff cap.
  const surge = input.service_type === 'taxi' ? 1 : Math.min(Math.max(input.surge_multiplier ?? 1, 1), tariff.max_surge_multiplier);

  // 1. Meter (gross if the tariff is tax-included, otherwise pre-tax)
  // The minimum fare applies before demand pricing, so a short trip surges like a long one.
  const rawMeter = Math.max(meterAmount(tariff, input.distance_m, input.wait_seconds) * tariff.multiplier, tariff.min_fare_cents) * surge;
  const meterCents = roundCents(rawMeter);

  const taxes = new Map<string, number>(components.map((c) => [c.code, 0]));
  let farePreTax: number;
  if (tariff.taxes_included) {
    const split = backOutTax(meterCents, components);
    farePreTax = split.preTax;
    addInto(taxes, split.taxes);
  } else {
    farePreTax = meterCents;
  }

  // 2. Surcharges (airport, bridge...) that match the trip's conditions
  const conditions = new Set(input.conditions ?? []);
  const surchargeLines: QuoteLine[] = [];
  let taxableAddOnBase = 0;
  for (const s of tariff.surcharges) {
    if (!conditions.has(s.applies_when)) continue;
    if (s.rate != null) {
      const amount = roundCents(farePreTax * s.rate);
      surchargeLines.push({ code: s.code, label: s.label, amount_cents: amount });
      if (s.taxable) taxableAddOnBase += amount;
      continue;
    }
    const included = s.taxes_included ?? tariff.taxes_included;
    if (s.taxable && included) {
      const split = backOutTax(s.amount_cents, components);
      surchargeLines.push({ code: s.code, label: s.label, amount_cents: split.preTax });
      addInto(taxes, split.taxes);
    } else {
      surchargeLines.push({ code: s.code, label: s.label, amount_cents: s.amount_cents });
      if (s.taxable) taxableAddOnBase += s.amount_cents;
    }
  }

  // 3. Regulatory per-trip fees (QC redevance, Ottawa PTC accessibility fee...)
  const feeLines: FeeLine[] = [];
  for (const f of taxRules.fees) {
    if (!f.service_types.includes(input.service_type)) continue;
    if (f.operator_types && !f.operator_types.includes(input.operator_type)) continue;
    if (f.taxable && f.with_tax_cents != null && components.length) {
      const own = feeTaxesTo(f.amount_cents, f.with_tax_cents, components);
      feeLines.push({ code: f.code, label: f.label, amount_cents: f.amount_cents, taxes: Object.fromEntries(own) });
      addInto(taxes, own);
      continue;
    }
    feeLines.push({ code: f.code, label: f.label, amount_cents: f.amount_cents });
    if (f.taxable) taxableAddOnBase += f.amount_cents;
  }

  // 4. Taxes on everything that was priced pre-tax
  const fareAddOnBase = tariff.taxes_included ? 0 : farePreTax;
  addInto(taxes, taxOnTop(fareAddOnBase + taxableAddOnBase, components));

  const surchargeTotal = surchargeLines.reduce((s, l) => s + l.amount_cents, 0);
  const feeTotal = feeLines.reduce((s, l) => s + l.amount_cents, 0);
  const taxLines: QuoteLine[] = components.map((c) => ({
    code: c.code,
    label: `${c.code} ${(c.rate * 100).toFixed(3).replace(/\.?0+$/, '')}%`,
    amount_cents: taxes.get(c.code) ?? 0,
  }));
  const taxTotal = taxLines.reduce((s, l) => s + l.amount_cents, 0);
  const subtotal = farePreTax + surchargeTotal + feeTotal;
  const totalBeforeTip = subtotal + taxTotal;

  // 5. Tip (not subject to GST/HST/QST when voluntary)
  const tipRate = input.tip_rate ?? 0;
  const tipBasis = input.tip_basis ?? 'fare_pre_tax';
  const tipBase = tipBasis === 'fare_pre_tax' ? farePreTax : tipBasis === 'meter_display' ? meterCents : totalBeforeTip;
  const tip = roundCents(tipBase * tipRate);

  // 6. Driver side: the platform fee (rate + flat) comes out of the fare, never added to the rider total.
  // It can't exceed what the driver earns before tip (fare + surcharges).
  const feeRate = input.platform_fee_rate ?? 0;
  const feeFlat = input.platform_fee_flat_cents ?? 0;
  const platformFee = Math.max(0, Math.min(roundCents(farePreTax * feeRate) + feeFlat, farePreTax + surchargeTotal));

  return {
    currency: 'CAD',
    tariff_id: tariff.id,
    fare_cents: farePreTax,
    surcharges: surchargeLines,
    fees: feeLines,
    taxes: taxLines,
    subtotal_cents: subtotal,
    tax_total_cents: taxTotal,
    total_before_tip_cents: totalBeforeTip,
    tip_cents: tip,
    total_cents: totalBeforeTip + tip,
    meter_display_cents: meterCents,
    surge_multiplier: surge,
    driver_payout: {
      platform_fee_cents: platformFee,
      platform_fee_rate: feeRate,
      platform_fee_flat_cents: feeFlat,
      net_to_driver_cents: farePreTax + surchargeTotal + tip - platformFee,
    },
  };
}
