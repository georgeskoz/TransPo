import type pg from 'pg';
import { defaultMarket, isTaxRemitter, validExpressRate, validFeeRule, type MarketSettings, type Operator, type TariffProfile, type TaxRules } from '@transpo/pricing';
import type { OnboardingSchema } from '@transpo/onboarding';

export interface JurisdictionLevel { id: string; code: string; level: string; timezone: string; depth: number }

export class Repo {
  constructor(private db: pg.Pool) {}

  /** Most specific jurisdiction first (municipality > province > country). */
  async jurisdictionChain(lat: number, lng: number): Promise<JurisdictionLevel[]> {
    const { rows } = await this.db.query('SELECT * FROM resolve_jurisdiction_chain($1, $2)', [lng, lat]);
    return rows;
  }

  /** Active tariffs in force at `at`, latest version per (jurisdiction, service, period), grouped per chain level. */
  async tariffsForChain(chain: JurisdictionLevel[], at: Date): Promise<TariffProfile[][]> {
    const { rows } = await this.db.query(
      `SELECT DISTINCT ON (jurisdiction_id, service_type, period) *
         FROM tariff_profiles
        WHERE jurisdiction_id = ANY($1) AND is_active AND effective_from <= $2 AND (effective_to IS NULL OR effective_to > $2)
        ORDER BY jurisdiction_id, service_type, period, version DESC`,
      [chain.map((c) => c.id), at],
    );
    return chain.map((c) => rows.filter((r) => r.jurisdiction_id === c.id).map(toTariff));
  }

  async taxRulesForChain(chain: JurisdictionLevel[], at: Date): Promise<{ rules: (TaxRules | null)[]; ids: string[] }> {
    const { rows } = await this.db.query(
      `SELECT DISTINCT ON (jurisdiction_id) id, jurisdiction_id, rules
         FROM tax_profiles
        WHERE jurisdiction_id = ANY($1) AND effective_from <= $2 AND (effective_to IS NULL OR effective_to > $2)
        ORDER BY jurisdiction_id, version DESC`,
      [chain.map((c) => c.id), at],
    );
    return {
      rules: chain.map((c) => rows.find((r) => r.jurisdiction_id === c.id)?.rules ?? null),
      ids: rows.map((r) => r.id),
    };
  }

  /**
   * Brand, operator and platform fee for a place: the most specific jurisdiction with market settings
   * in force at `at` (latest version), else TransPo with `defaultFeeRate`.
   */
  async marketForChain(chain: JurisdictionLevel[], at: Date, defaultFeeRate = 0): Promise<MarketSettings> {
    if (!chain.length) return defaultMarket(defaultFeeRate);
    const { rows } = await this.db.query(
      `SELECT DISTINCT ON (m.jurisdiction_id) m.id, m.jurisdiction_id, j.code AS market, m.brand, m.platform_fee, m.receipt, m.tax, m.parcel, row_to_json(o) AS operator, row_to_json(po) AS parcel_operator
         FROM market_settings m JOIN jurisdictions j ON j.id = m.jurisdiction_id
         LEFT JOIN operators o ON o.code = m.operator_code LEFT JOIN operators po ON po.code = m.parcel_operator_code
        WHERE m.jurisdiction_id = ANY($1) AND m.effective_from <= $2
        ORDER BY m.jurisdiction_id, m.version DESC`,
      [chain.map((c) => c.id), at],
    );
    for (const c of chain) {
      const r = rows.find((x) => x.jurisdiction_id === c.id);
      if (r) return toMarket(r, defaultFeeRate);
    }
    return defaultMarket(defaultFeeRate);
  }

  /** The chain for a jurisdiction code (itself, then its parents), e.g. CA-QC-GATINEAU > CA-QC > CA. */
  async chainForCode(code: string): Promise<JurisdictionLevel[]> {
    const { rows } = await this.db.query(
      `WITH RECURSIVE up AS (
         SELECT id, parent_id, code, level, timezone, 0 AS depth FROM jurisdictions WHERE code = $1
         UNION ALL SELECT j.id, j.parent_id, j.code, j.level, j.timezone, up.depth + 1 FROM jurisdictions j JOIN up ON j.id = up.parent_id)
       SELECT id, code, level, timezone, depth FROM up ORDER BY depth`, [code]);
    return rows;
  }

  /** The market settings a trip was booked under (by id), or null. */
  async marketById(id: string): Promise<MarketSettings | null> {
    const { rows } = await this.db.query(
      `SELECT m.id, m.jurisdiction_id, j.code AS market, m.brand, m.platform_fee, m.receipt, m.tax, m.parcel, row_to_json(o) AS operator, row_to_json(po) AS parcel_operator
         FROM market_settings m JOIN jurisdictions j ON j.id = m.jurisdiction_id
         LEFT JOIN operators o ON o.code = m.operator_code LEFT JOIN operators po ON po.code = m.parcel_operator_code WHERE m.id = $1`, [id]);
    return rows[0] ? toMarket(rows[0], 0) : null;
  }

  async publishedOnboardingSchema(chain: JurisdictionLevel[], driverClass: string): Promise<OnboardingSchema | null> {
    const { rows } = await this.db.query(
      `SELECT DISTINCT ON (jurisdiction_id) jurisdiction_id, schema FROM onboarding_schemas
        WHERE jurisdiction_id = ANY($1) AND driver_class = $2 AND is_published
        ORDER BY jurisdiction_id, version DESC`,
      [chain.map((c) => c.id), driverClass],
    );
    for (const c of chain) {
      const hit = rows.find((r) => r.jurisdiction_id === c.id);
      if (hit) return hit.schema;
    }
    return null;
  }

  async tariffById(id: string): Promise<TariffProfile | null> {
    const { rows } = await this.db.query('SELECT * FROM tariff_profiles WHERE id = $1', [id]);
    return rows[0] ? toTariff(rows[0]) : null;
  }

  async getDriver(id: string) {
    const { rows } = await this.db.query('SELECT * FROM drivers WHERE id = $1', [id]);
    return rows[0] ?? null;
  }

  async setDriverMode(id: string, mode: string) {
    const { rows } = await this.db.query('UPDATE drivers SET active_mode = $2 WHERE id = $1 RETURNING id, active_mode', [id, mode]);
    return rows[0];
  }
}

function toTariff(r: Record<string, any>): TariffProfile {
  return {
    id: r.id,
    service_type: r.service_type,
    period: r.period,
    window_start: String(r.window_start).slice(0, 5),
    window_end: String(r.window_end).slice(0, 5),
    base_fare_cents: r.base_fare_cents,
    per_km_cents: Number(r.per_km_cents),
    per_min_wait_cents: Number(r.per_min_wait_cents),
    distance_increment_m: r.distance_increment_m == null ? null : Number(r.distance_increment_m),
    distance_increment_cents: r.distance_increment_cents,
    min_fare_cents: r.min_fare_cents,
    multiplier: Number(r.multiplier),
    max_surge_multiplier: Number(r.max_surge_multiplier),
    surcharges: r.surcharges,
    taxes_included: r.taxes_included,
  };
}

/** An operators row (row_to_json) as Operator. */
export function toOperator(o: Record<string, any> | null | undefined): Operator | null {
  return o ? {
    code: o.code, legal_name: o.legal_name, display_name: o.display_name, gst_hst_number: o.gst_hst_number ?? null,
    qst_number: o.qst_number ?? null, neq: o.neq ?? null, ctq_number: o.ctq_number ?? null,
    address: o.address ?? null, logo_url: o.logo_url ?? null, services: Array.isArray(o.services) ? o.services : ['taxi', 'parcel'],
  } : null;
}

/** A market_settings row as MarketSettings. A malformed fee rule falls back to the default rate (and is logged by ops checks). */
function toMarket(r: Record<string, any>, defaultFeeRate: number): MarketSettings {
  const d = defaultMarket(defaultFeeRate);
  const fee = r.platform_fee ?? {};
  return {
    id: r.id,
    market: r.market,
    brand: { ...d.brand, powered_by: true, ...r.brand },
    operator: toOperator(r.operator),
    parcel_operator: toOperator(r.parcel_operator),
    platform_fee: {
      taxi: validFeeRule(fee.taxi) ? fee.taxi : d.platform_fee.taxi,
      parcel: validFeeRule(fee.parcel) ? fee.parcel : d.platform_fee.parcel,
      placeholder: !!fee.placeholder,
    },
    receipt: { ...d.receipt, ...r.receipt },
    tax: { remitter: isTaxRemitter(r.tax?.remitter) ? r.tax.remitter : null },
    parcel: { express_rate: validExpressRate(r.parcel?.express_rate) ? r.parcel.express_rate : d.parcel.express_rate },
  };
}
