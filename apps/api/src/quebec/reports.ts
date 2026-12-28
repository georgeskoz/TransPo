import type pg from 'pg';
import { DEFAULT_QC_QUICK_METHOD, quickMethodAmounts, roundCents, type QuickMethodRates } from '@transpo/pricing';

/**
 * Reports Quebec asks of a registered répartiteur (dispatcher) or a répondant (transportation system
 * operator), built from the database. Section numbers are those of the Regulation respecting remunerated passenger transportation by
 * automobile (chapter T-11.2, r. 4). The CTQ asks that reports follow "the model provided by the
 * Commission on its website": column names below follow the regulation's wording until that model
 * is obtained from the CTQ (docs/QUEBEC.md).
 * Times are local (America/Toronto, the same as Quebec), ISO 8601 without offset.
 */

const TZ = 'America/Toronto';
const GST_RATE = 0.05;
const QST_RATE = 0.09975;
const QC_TRIPS = `t.service_type = 'taxi' AND (j.code = 'CA-QC' OR j.code LIKE 'CA-QC-%')`;
const local = (col: string) => `to_char(${col} AT TIME ZONE '${TZ}', 'YYYY-MM-DD"T"HH24:MI:SS')`;

export interface Period { from: string; to: string; label: string }

/** "2026-Q4" -> Oct 1 to Jan 1; "2026-11" -> Nov 1 to Dec 1. Dates are local, end exclusive. */
export function parsePeriod(p: string): Period {
  let m = /^(\d{4})-Q([1-4])$/.exec(p);
  if (m) {
    const y = Number(m[1]); const q = Number(m[2]);
    const start = (q - 1) * 3 + 1;
    const end = q === 4 ? `${y + 1}-01-01` : `${y}-${String(start + 3).padStart(2, '0')}-01`;
    return { from: `${y}-${String(start).padStart(2, '0')}-01`, to: end, label: p };
  }
  m = /^(\d{4})-(0[1-9]|1[0-2])$/.exec(p);
  if (m) {
    const y = Number(m[1]); const mo = Number(m[2]);
    const end = mo === 12 ? `${y + 1}-01-01` : `${y}-${String(mo + 1).padStart(2, '0')}-01`;
    return { from: `${p}-01`, to: end, label: p };
  }
  throw new Error('period must look like 2026-Q4 or 2026-11');
}

const yesNo = (b: boolean | null) => (b == null ? '' : b ? 'oui' : 'non');
const money = (cents: number | null) => (cents == null ? '' : (cents / 100).toFixed(2));
const MODE = { exclusive: 'exclusif', adapted: 'automobile adaptée', shared: 'partagé' } as const;
const CATEGORY = { sedan: 'berline', adapted: 'adaptée', accessible: 'accessible', limousine: 'limousine' } as const;
const ENGINE = { electric: 'électrique', plug_in_hybrid: 'hybride rechargeable', hybrid: 'hybride', gasoline: 'essence', diesel: 'diesel', other: 'autre' } as const;
const emissions = (low: boolean, engine: keyof typeof ENGINE | null) => (engine == null ? '' : low ? 'faibles émissions' : ENGINE[engine]);

export interface Report { title: string; period?: string; columns: string[]; rows: (string | number)[][]; warnings: string[]; totals?: Record<string, string | number> }

export function toCsv(r: Report): string {
  const cell = (v: string | number) => {
    const s = String(v ?? '');
    return /[",\n;]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  // BOM so Excel opens the accents correctly.
  return '﻿' + [r.columns, ...r.rows].map((row) => row.map(cell).join(',')).join('\r\n') + '\r\n';
}

/** What was billed and paid for each trip: captured payments less refunds, transfers less reversals. */
const MONEY_JOIN = `
  LEFT JOIN LATERAL (SELECT COALESCE(SUM(p.captured_cents - p.refunded_cents), 0)::int AS billed
                       FROM payments p WHERE p.trip_id = t.id AND p.status = 'captured') pay ON true
  LEFT JOIN LATERAL (SELECT COALESCE(SUM(x.amount_cents - x.reversed_cents), 0)::int AS paid
                       FROM driver_transfers x WHERE x.trip_id = t.id) tr ON true`;

export class QuebecReports {
  constructor(private db: pg.Pool, private opts: { operatorId: string | null; quickMethod?: QuickMethodRates }) {}

  private range(p: Period) {
    return [`${p.from} 00:00`, `${p.to} 00:00`];
  }

  /** s. 35: quarterly report to the CTQ on each trip requested through the app. */
  async ctqTripReport(period: string): Promise<Report> {
    const p = parsePeriod(period);
    const { rows } = await this.db.query(
      `SELECT to_char(t.completed_at AT TIME ZONE '${TZ}', 'YYYY-MM') AS month,
              ${local('t.requested_at')} AS requested, t.transport_mode, d.licence_file_number,
              ${local('COALESCE(t.started_at, t.completed_at)')} AS started, t.started_at IS NULL AS no_start,
              ST_Y(t.pickup_point::geometry) AS plat, ST_X(t.pickup_point::geometry) AS plng, t.pickup_address,
              ${local('t.completed_at')} AS ended,
              ST_Y(t.dropoff_point::geometry) AS dlat, ST_X(t.dropoff_point::geometry) AS dlng, t.dropoff_address,
              pay.billed, tr.paid, t.id,
              v.plate, v.vin, v.owner_identifier, v.make, v.model, v.model_year, v.category, v.has_taximeter, v.has_domelight,
              v.low_emission, v.engine_type
         FROM trips t JOIN jurisdictions j ON j.id = t.jurisdiction_id
         LEFT JOIN drivers d ON d.id = t.driver_id
         LEFT JOIN vehicles v ON v.id = t.vehicle_id
         ${MONEY_JOIN}
        WHERE ${QC_TRIPS} AND t.status = 'completed'
          AND t.completed_at >= ($1::timestamp AT TIME ZONE '${TZ}') AND t.completed_at < ($2::timestamp AT TIME ZONE '${TZ}')
        ORDER BY t.completed_at`, this.range(p));
    const warnings: string[] = [];
    if (!this.opts.operatorId) warnings.push("CTQ_OPERATOR_ID n'est pas défini : l'identifiant attribué par la CTQ est vide.");
    const place = (lat: number, lng: number, addr: string | null) => `${addr ? `${addr} ` : ''}(${lat.toFixed(5)}, ${lng.toFixed(5)})`;
    const out = rows.map((r) => {
      if (!r.licence_file_number) warnings.push(`Course ${r.id} : numéro de dossier du permis du chauffeur manquant.`);
      if (!r.vin) warnings.push(`Course ${r.id} : automobile non inscrite.`);
      if (r.no_start) warnings.push(`Course ${r.id} : heure de début inconnue (heure de fin utilisée).`);
      return [
        r.month, this.opts.operatorId ?? '', r.requested, MODE[r.transport_mode as keyof typeof MODE], r.licence_file_number ?? '',
        r.started, place(r.plat, r.plng, r.pickup_address), r.ended, place(r.dlat, r.dlng, r.dropoff_address),
        money(r.billed), money(r.paid),
        r.plate ?? '', r.vin ?? '', r.owner_identifier ?? '', r.make ?? '', r.model ?? '', r.model_year ?? '',
        r.category ? CATEGORY[r.category as keyof typeof CATEGORY] : '', r.vin ? yesNo(r.has_taximeter) : '', r.vin ? yesNo(r.has_domelight) : '',
        r.vin ? emissions(r.low_emission, r.engine_type) : '',
      ];
    });
    return {
      title: 'Rapport des courses demandées par un moyen technologique (RTRPPA, art. 51 répartiteur / art. 35 répondant)',
      period: p.label,
      columns: [
        'mois', 'identifiant_ctq', 'date_heure_demande', 'mode_transport', 'numero_dossier_permis_chauffeur',
        'date_heure_debut', 'point_depart', 'date_heure_fin', 'destination', 'montant_facture_client', 'montant_verse_chauffeur',
        'plaque', 'nid', 'identifiant_proprietaire', 'marque', 'modele', 'annee_modele', 'type_automobile', 'taximetre', 'lanternon',
        'faibles_emissions_ou_motorisation',
      ],
      rows: out,
      warnings,
      totals: { courses: out.length },
    };
  }

  /** s. 29: register of trips (date and time, amount billed, amount paid to the driver). Keep 3 years. */
  async tripRegister(period: string): Promise<Report> {
    const p = parsePeriod(period);
    const { rows } = await this.db.query(
      `SELECT t.id, ${local('COALESCE(t.started_at, t.completed_at)')} AS at, pay.billed, tr.paid, r.receipt_number
         FROM trips t JOIN jurisdictions j ON j.id = t.jurisdiction_id LEFT JOIN receipts r ON r.trip_id = t.id
         ${MONEY_JOIN}
        WHERE ${QC_TRIPS} AND t.status = 'completed'
          AND t.completed_at >= ($1::timestamp AT TIME ZONE '${TZ}') AND t.completed_at < ($2::timestamp AT TIME ZONE '${TZ}')
        ORDER BY t.completed_at`, this.range(p));
    return {
      title: 'Registre des courses (RTRPPA, art. 49 répartiteur / art. 29 répondant)',
      period: p.label,
      columns: ['course', 'date_heure', 'montant_facture_client', 'montant_verse_chauffeur', 'numero_recu'],
      rows: rows.map((r) => [r.id, r.at, money(r.billed), money(r.paid), r.receipt_number ?? '']),
      warnings: [],
      totals: {
        courses: rows.length,
        montant_facture_client: money(rows.reduce((s, r) => s + r.billed, 0)),
        montant_verse_chauffeur: money(rows.reduce((s, r) => s + r.paid, 0)),
      },
    };
  }

  /** s. 37: quarterly data to the Minister of Transport on requests that need an adapted automobile. */
  async adaptedRequests(period: string): Promise<Report> {
    const p = parsePeriod(period);
    const { rows } = await this.db.query(
      `SELECT t.id, ${local('t.requested_at')} AS requested, ${local('COALESCE(t.scheduled_for, t.requested_at)')} AS wanted,
              ${local('t.started_at')} AS started, ${local('t.completed_at')} AS ended, t.status
         FROM trips t JOIN jurisdictions j ON j.id = t.jurisdiction_id
        WHERE ${QC_TRIPS} AND t.transport_mode = 'adapted'
          AND t.requested_at >= ($1::timestamp AT TIME ZONE '${TZ}') AND t.requested_at < ($2::timestamp AT TIME ZONE '${TZ}')
        ORDER BY t.requested_at`, this.range(p));
    const why = (s: string) => (s === 'cancelled' ? 'annulée par le client' : s === 'unfulfilled' ? 'aucune automobile adaptée disponible' : s === 'completed' ? '' : 'en cours');
    return {
      title: 'Demandes de courses en automobile adaptée (RTRPPA, art. 53 répartiteur / art. 37 répondant)',
      period: p.label,
      columns: ['course', 'date_heure_demande', 'date_heure_course_demandee', 'date_heure_debut', 'date_heure_fin', 'raison_course_non_effectuee'],
      rows: rows.map((r) => [r.id, r.requested, r.wanted, r.started ?? '', r.ended ?? '', why(r.status)]),
      warnings: ["Le service n'offre pas encore d'automobiles adaptées : ce rapport ne contient que les demandes marquées « adaptée »."],
    };
  }

  /** ss. 26-28: register of vehicles (kept while registered + 5 years). Shared daily with the SAAQ (s. 30). */
  async vehicleRegister(): Promise<Report> {
    const { rows } = await this.db.query(
      `SELECT v.*, ${local('v.registered_at')} AS reg, ${local('v.struck_off_at')} AS off
         FROM vehicles v WHERE v.struck_off_at IS NULL OR v.struck_off_at > now() - interval '5 years'
        ORDER BY v.registered_at NULLS LAST, v.created_at`);
    return {
      title: 'Registre des automobiles inscrites (RTRPPA, art. 26)',
      columns: ['proprietaire', 'coordonnees_proprietaire', 'numero_dossier_certificat_immatriculation', 'plaque', 'nid', 'marque', 'modele',
        'annee_modele', 'odometre_inscription_km', 'taximetre', 'lanternon', 'faibles_emissions_ou_motorisation', 'conditions_verifiees',
        'date_inscription', 'date_radiation'],
      rows: rows.map((v) => [v.owner_name, v.owner_contact ?? '', v.registration_record_number ?? '', v.plate, v.vin, v.make, v.model,
        v.model_year, v.odometer_km_at_registration ?? '', yesNo(v.has_taximeter), yesNo(v.has_domelight), emissions(v.low_emission, v.engine_type),
        yesNo(!!v.conditions_verified_at), v.reg ?? '', v.off ?? '']),
      warnings: rows.filter((v) => !v.registered_at).map((v) => `Automobile ${v.plate} : en attente de vérification (pas encore inscrite).`),
    };
  }

  /** s. 27: register of drivers serving Quebec. */
  async driverRegister(): Promise<Report> {
    const { rows } = await this.db.query(
      `SELECT d.id, u.full_name, u.phone_e164, u.email, d.licence_file_number, d.conditions_verified_at,
              ${local('d.registered_at')} AS reg, ${local('d.struck_off_at')} AS off
         FROM drivers d JOIN users u ON u.id = d.user_id
        WHERE d.driver_class = 'taxi_and_delivery'
          AND (d.struck_off_at IS NULL OR d.struck_off_at > now() - interval '5 years')
          AND EXISTS (SELECT 1 FROM driver_permits p JOIN jurisdictions j ON j.id = p.jurisdiction_id
                       WHERE p.driver_id = d.id AND (j.code = 'CA-QC' OR j.code LIKE 'CA-QC-%'))
        ORDER BY d.registered_at NULLS LAST, d.created_at`);
    return {
      title: 'Registre des chauffeurs inscrits (RTRPPA, art. 27)',
      columns: ['chauffeur', 'coordonnees', 'numero_dossier_permis', 'conditions_verifiees', 'date_inscription', 'date_radiation'],
      rows: rows.map((d) => [d.full_name ?? '', [d.phone_e164, d.email].filter(Boolean).join(' '), d.licence_file_number ?? '',
        yesNo(!!d.conditions_verified_at), d.reg ?? '', d.off ?? '']),
      warnings: rows.filter((d) => !d.licence_file_number).map((d) => `Chauffeur ${d.full_name ?? d.id} : numéro de dossier du permis manquant.`),
    };
  }

  /**
   * What each driver reports on their GST/QST return for the period. Amounts are for the fares of
   * Quebec rides (tips and the redevance excluded), net of refunds. Each trip follows the GST/QST
   * mode it was settled under (set in the portal, frozen on the trip):
   *  - 'agent': TransPo collected the tax and remitted it to Revenu Québec for the driver;
   *  - 'driver': the tax was paid out to the driver, who remits it to Revenu Québec;
   *  - 'platform': TransPo is the supplier: the trip is TransPo's sale, not the driver's (left out).
   */
  async driverTaxStatements(period: string): Promise<Report> {
    const p = parsePeriod(period);
    const rates = this.opts.quickMethod ?? DEFAULT_QC_QUICK_METHOD;
    const { rows } = await this.db.query(
      `SELECT d.id, u.full_name, d.gst_hst_number, d.qst_number, x.breakdown, x.amount_cents, x.reversed_cents,
              fp.captured_cents, fp.refunded_cents, t.tax_remitter
         FROM trips t JOIN jurisdictions j ON j.id = t.jurisdiction_id
         JOIN payments fp ON fp.trip_id = t.id AND fp.kind = 'fare' AND fp.status = 'captured'
         JOIN driver_transfers x ON x.payment_id = fp.id
         JOIN drivers d ON d.id = x.driver_id JOIN users u ON u.id = d.user_id
        WHERE ${QC_TRIPS} AND t.status = 'completed'
          AND t.completed_at >= ($1::timestamp AT TIME ZONE '${TZ}') AND t.completed_at < ($2::timestamp AT TIME ZONE '${TZ}')`,
      this.range(p));
    const tipRows = (await this.db.query(
      `SELECT x.driver_id, SUM(x.amount_cents - x.reversed_cents)::int AS paid
         FROM trips t JOIN jurisdictions j ON j.id = t.jurisdiction_id
         JOIN payments tp ON tp.trip_id = t.id AND tp.kind = 'tip' AND tp.status = 'captured'
         JOIN driver_transfers x ON x.payment_id = tp.id
        WHERE ${QC_TRIPS} AND t.completed_at >= ($1::timestamp AT TIME ZONE '${TZ}') AND t.completed_at < ($2::timestamp AT TIME ZONE '${TZ}')
        GROUP BY x.driver_id`, this.range(p))).rows;
    const by = new Map<string, { name: string; gst_no: string; qst_no: string; trips: number; sales: number; gst: number; qst: number; byTranspo: number; byDriver: number; paid: number; modes: Set<string> }>();
    let platformTrips = 0;
    for (const r of rows) {
      const b = r.breakdown ?? {};
      // Trips from before the setting existed carry no mode: the transfer tells (tax paid out = driver).
      const mode: string = b.tax_remitter ?? r.tax_remitter ?? (b.tax_cents > 0 ? 'driver' : 'agent');
      if (mode === 'platform') { platformTrips += 1; continue; }
      // A refund on the fare reduces the driver's sales and the tax in the same proportion.
      const keep = r.captured_cents > 0 ? 1 - Math.min(r.refunded_cents, r.captured_cents) / r.captured_cents : 0;
      const gst = roundCents((b.fare_gst_cents ?? 0) * keep);
      const qst = roundCents((b.fare_qst_cents ?? 0) * keep);
      const net = roundCents((b.net_cents ?? 0) * keep) + roundCents((b.platform_fee_cents ?? 0) * keep);
      const e = by.get(r.id) ?? { name: r.full_name ?? '', gst_no: r.gst_hst_number ?? '', qst_no: r.qst_number ?? '', trips: 0, sales: 0, gst: 0, qst: 0, byTranspo: 0, byDriver: 0, paid: 0, modes: new Set<string>() };
      e.trips += 1;
      e.sales += net + gst + qst;
      e.gst += gst; e.qst += qst;
      if (mode === 'agent') e.byTranspo += gst + qst; else e.byDriver += gst + qst;
      e.modes.add(mode);
      e.paid += r.amount_cents - r.reversed_cents;
      by.set(r.id, e);
    }
    for (const t of tipRows) { const e = by.get(t.driver_id); if (e) e.paid += t.paid; }
    const out = [...by.values()].sort((a, b) => a.name.localeCompare(b.name)).map((e) => {
      const qm = quickMethodAmounts(e.sales, rates);
      const mode = [...e.modes].map((m) => (m === 'agent' ? 'TransPo remet' : 'chauffeur remet')).join(' + ');
      return [e.name, e.gst_no, e.qst_no, e.trips, money(e.sales), money(e.gst), money(e.qst), money(qm.gst_cents), money(qm.qst_cents),
        money(e.byTranspo), money(e.paid), money(e.byDriver), mode];
    });
    return {
      title: 'Relevé TPS/TVQ des chauffeurs',
      period: p.label,
      columns: ['chauffeur', 'no_tps', 'no_tvq', 'courses', 'montant_percu_taxes_incluses', 'tps_percue', 'tvq_percue',
        'tps_a_declarer_methode_rapide', 'tvq_a_declarer_methode_rapide', 'montant_remis_a_revenu_quebec', 'montant_remis_au_chauffeur',
        'tps_tvq_versees_au_chauffeur_a_remettre_par_lui', 'qui_remet'],
      rows: out,
      warnings: [
        ...(platformTrips ? [`${platformTrips} course(s) réglée(s) avec TransPo comme fournisseur : ventes de TransPo, absentes de ce relevé.`] : []),
        `Taux de la méthode rapide utilisés : TPS ${(rates.gst * 100).toFixed(1)} %, TVQ ${(rates.qst * 100).toFixed(1)} %. À confirmer avec l'entente et le comptable.`,
        ...[...by.values()].filter((e) => !e.gst_no || !e.qst_no).map((e) => `${e.name} : numéro de TPS ou de TVQ manquant.`),
      ],
    };
  }

  /** The redevance (dues) the platform remits to Revenu Québec for the period, with GST/QST on it. */
  async redevanceSummary(period: string): Promise<Report> {
    const p = parsePeriod(period);
    const { rows } = await this.db.query(
      `SELECT COALESCE(t.final_quote, t.quote) AS q
         FROM trips t JOIN jurisdictions j ON j.id = t.jurisdiction_id
        WHERE ${QC_TRIPS} AND t.status = 'completed' AND t.charged_cents IS NOT NULL
          AND t.completed_at >= ($1::timestamp AT TIME ZONE '${TZ}') AND t.completed_at < ($2::timestamp AT TIME ZONE '${TZ}')`,
      this.range(p));
    let n = 0; let dues = 0; let gst = 0; let qst = 0;
    for (const { q } of rows) {
      const f = (q?.fees ?? []).find((x: { code: string }) => x.code === 'QC_REDEVANCE');
      if (!f) continue;
      n += 1; dues += f.amount_cents;
      // GST/QST apply to the redevance (Revenu Québec): as collected ($1.05 with tax), else at the statutory rates.
      gst += f.taxes?.GST ?? roundCents(f.amount_cents * GST_RATE);
      qst += f.taxes?.QST ?? roundCents(f.amount_cents * QST_RATE);
    }
    return {
      title: 'Redevance – transport rémunéré de personnes',
      period: p.label,
      columns: ['courses', 'redevance', 'tps_sur_redevance', 'tvq_sur_redevance', 'total_a_remettre'],
      rows: [[n, money(dues), money(gst), money(qst), money(dues + gst + qst)]],
      warnings: [],
    };
  }
}
