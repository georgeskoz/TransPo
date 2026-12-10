import type pg from 'pg';
import QRCode from 'qrcode';
import { isQuebec } from '@transpo/pricing';

/**
 * Revenu Québec mandatory billing ("facturation obligatoire") for paid passenger transport.
 *
 * Every invoice for a ride that starts in Quebec must be produced by a sales-recording system (SEV)
 * certified by Revenu Québec and sent to its MEV-WEB service at the end of the trip. MEV-WEB answers
 * with its own transaction number, processing time and a QR code, which go on the invoice. If it
 * can't be reached, the invoice says "PROBLÈME DE COMMUNICATION" and the transaction must still be
 * sent within 48 hours. Refunds are credit notes ("notes de crédit"), recorded the same way.
 *
 * The API plays the SEV in "server" mode. Sending to MEV-WEB needs Revenu Québec's certification
 * (partner registration, specifications SW-73 and test cases SW-77/78), which only Revenu Québec
 * can grant, so no real MEV-WEB recorder exists yet. Until then:
 *  - 'simulate' records and numbers every transaction and marks it SIMULATED (development, tests,
 *    closed pilots with test cards). Nothing reaches Revenu Québec.
 *  - 'off' records transactions as pending, so they can be sent once a certified recorder exists.
 * See docs/QUEBEC.md.
 */

export interface SevTransaction {
  id: string;
  sev_number: number;
  kind: 'invoice' | 'credit_note';
  trip_id: string;
  device_id: string;
  created_at: Date;
  pricing_type: string;
  subtotal_cents: number;
  gst_cents: number;
  qst_cents: number;
  total_cents: number;
  tip_cents: number;
  payload: Record<string, unknown>;
}

export interface MevWebAnswer { rq_transaction_id: string; processed_at: Date; qr_url: string | null }

/** MEV-WEB could not be reached: keep the transaction and try again (48 hours at most). */
export class CommunicationError extends Error {}

export interface SalesRecorder {
  readonly name: string;
  /** True only for a recorder Revenu Québec certified. */
  readonly certified: boolean;
  readonly simulated: boolean;
  send(tx: SevTransaction): Promise<MevWebAnswer>;
}

/** Numbers and keeps transactions without sending them anywhere. */
export class SimulatedRecorder implements SalesRecorder {
  readonly name = 'simulate';
  readonly certified = false;
  readonly simulated = true;
  async send(tx: SevTransaction): Promise<MevWebAnswer> {
    return { rq_transaction_id: `SIMULATION-${tx.sev_number}`, processed_at: new Date(), qr_url: null };
  }
}

export interface QcBillingConfig {
  recorder: SalesRecorder | null;
  /** Unique id of the "device" that starts transactions: our SEV server. */
  deviceId: string;
  /**
   * Whether Quebec passenger rides can be booked. Production needs a certified recorder, unless
   * QC_PILOT_WITHOUT_BILLING=1 for a closed pilot that takes no real fares.
   */
  ridesEnabled: boolean;
}

export function qcBillingConfigFromEnv(env: NodeJS.ProcessEnv = process.env): QcBillingConfig {
  const prod = env.NODE_ENV === 'production';
  const pilot = env.QC_PILOT_WITHOUT_BILLING === '1';
  // A closed pilot simulates the transactions (receipts say SIMULATION) instead of leaving every ride's
  // invoice waiting for a recorder that does not exist, which would trip /health/ops after 24 hours.
  const provider = env.QC_BILLING_PROVIDER || (prod && !pilot ? 'off' : 'simulate');
  let recorder: SalesRecorder | null;
  if (provider === 'off') recorder = null;
  else if (provider === 'simulate') recorder = new SimulatedRecorder();
  else if (provider === 'mevweb') {
    throw new Error('QC_BILLING_PROVIDER=mevweb needs a sales-recording system certified by Revenu Québec, which is not built yet (docs/QUEBEC.md). Use off or simulate.');
  } else throw new Error(`Unknown QC_BILLING_PROVIDER "${provider}" (use off or simulate).`);
  return {
    recorder,
    deviceId: env.QC_SEV_DEVICE_ID || 'TRANSPO-SRV-01',
    ridesEnabled: !prod || !!recorder?.certified || pilot,
  };
}

type Db = pg.Pool;

export class QcBilling {
  constructor(private db: Db, readonly cfg: QcBillingConfig, private log: (m: string, x?: Record<string, unknown>) => void = () => {}) {}

  get ridesEnabled() { return this.cfg.ridesEnabled; }

  /** Records the invoice of a completed Quebec passenger trip (no-op for anything else). Safe to repeat. */
  async recordInvoice(tripId: string) {
    const t = (await this.db.query(
      `SELECT t.id, t.service_type, t.driver_id, j.code, r.payload
         FROM trips t JOIN jurisdictions j ON j.id = t.jurisdiction_id JOIN receipts r ON r.trip_id = t.id
        WHERE t.id = $1`, [tripId])).rows[0];
    if (!t || t.service_type !== 'taxi' || !isQuebec(t.code)) return null;
    const p = t.payload;
    const tax = (code: string) => p.lines.find((l: { code: string }) => l.code === code)?.amount_cents ?? 0;
    const tip = p.lines.find((l: { code: string }) => l.code === 'TIP')?.amount_cents ?? 0;
    const row = (await this.db.query(
      `INSERT INTO qc_sales_transactions (trip_id, kind, driver_id, device_id, pricing_type, subtotal_cents, gst_cents, qst_cents, total_cents, tip_cents, payload, simulated)
       VALUES ($1, 'invoice', $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
       ON CONFLICT (trip_id) WHERE kind = 'invoice' DO NOTHING RETURNING id`,
      [tripId, t.driver_id, this.cfg.deviceId, p.qc_invoice?.pricing_type ?? 'application', p.subtotal_cents, tax('GST'), tax('QST'),
        p.total_cents, tip, p, !!this.cfg.recorder?.simulated])).rows[0];
    if (row) await this.transmit(row.id);
    return row?.id ?? null;
  }

  /** A refund on a Quebec ride is a credit note: GST and QST are refunded in proportion. */
  async recordCreditNote(tripId: string, refundId: string) {
    const inv = (await this.db.query(`SELECT * FROM qc_sales_transactions WHERE trip_id = $1 AND kind = 'invoice'`, [tripId])).rows[0];
    if (!inv) return null;
    const r = (await this.db.query(`SELECT r.amount_cents, r.reason, p.kind FROM refunds r JOIN payments p ON p.id = r.payment_id WHERE r.id = $1`, [refundId])).rows[0];
    if (!r || r.kind !== 'fare') return null; // a refunded tip carries no tax
    const taxed = inv.total_cents - inv.tip_cents;
    // Refunds come off the taxable part first, then the tip.
    const share = taxed > 0 ? Math.min(1, r.amount_cents / taxed) : 0;
    const gst = Math.round(inv.gst_cents * share);
    const qst = Math.round(inv.qst_cents * share);
    const row = (await this.db.query(
      `INSERT INTO qc_sales_transactions (trip_id, kind, refund_id, driver_id, device_id, pricing_type, subtotal_cents, gst_cents, qst_cents, total_cents, payload, simulated)
       VALUES ($1, 'credit_note', $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
       ON CONFLICT DO NOTHING RETURNING id`,
      [tripId, refundId, inv.driver_id, this.cfg.deviceId, inv.pricing_type, -(Math.min(r.amount_cents, taxed) - gst - qst), -gst, -qst,
        -r.amount_cents, { reason: r.reason, invoice_sev_number: Number(inv.sev_number) }, !!this.cfg.recorder?.simulated])).rows[0];
    if (row) await this.transmit(row.id);
    return row?.id ?? null;
  }

  /** Sends one transaction to MEV-WEB. Never throws: failures stay on the row for the retry loop. */
  async transmit(id: string) {
    const rec = this.cfg.recorder;
    if (!rec) return;
    const tx = (await this.db.query(
      `UPDATE qc_sales_transactions SET attempts = attempts + 1 WHERE id = $1 AND status <> 'transmitted' RETURNING *`, [id])).rows[0];
    if (!tx) return;
    try {
      const a = await rec.send({ ...tx, sev_number: Number(tx.sev_number) });
      await this.db.query(
        `UPDATE qc_sales_transactions SET status = 'transmitted', rq_transaction_id = $2, rq_processed_at = $3, qr_url = $4, last_error = NULL, simulated = $5 WHERE id = $1`,
        [id, a.rq_transaction_id, a.processed_at, a.qr_url, rec.simulated]);
    } catch (e) {
      const comm = e instanceof CommunicationError;
      this.log('qc billing: transmission failed', { id, error: (e as Error).message, retry: comm });
      await this.db.query(`UPDATE qc_sales_transactions SET status = $2, last_error = $3 WHERE id = $1`, [id, comm ? 'pending' : 'failed', (e as Error).message]);
    }
  }

  /** Retries everything not yet transmitted (run every few minutes). */
  async retryPending() {
    if (!this.cfg.recorder) return 0;
    const rows = (await this.db.query(`SELECT id FROM qc_sales_transactions WHERE status <> 'transmitted' ORDER BY created_at LIMIT 500`)).rows;
    for (const r of rows) await this.transmit(r.id);
    return rows.length;
  }

  /** Staff view: counts, and what is late (past the 48-hour limit). */
  async status() {
    const c = (await this.db.query(
      `SELECT count(*) FILTER (WHERE status = 'transmitted' AND NOT simulated)::int AS transmitted,
              count(*) FILTER (WHERE simulated)::int AS simulated,
              count(*) FILTER (WHERE status <> 'transmitted')::int AS waiting,
              count(*) FILTER (WHERE status <> 'transmitted' AND transmit_by < now())::int AS overdue
         FROM qc_sales_transactions`)).rows[0];
    const waiting = (await this.db.query(
      `SELECT id, sev_number::int, trip_id, kind, status, attempts, last_error, created_at, transmit_by, total_cents
         FROM qc_sales_transactions WHERE status <> 'transmitted' ORDER BY created_at LIMIT 200`)).rows;
    return {
      recorder: this.cfg.recorder?.name ?? 'off',
      certified: !!this.cfg.recorder?.certified,
      rides_enabled: this.cfg.ridesEnabled,
      device_id: this.cfg.deviceId,
      ...c,
      waiting_list: waiting,
    };
  }

  /** The Revenu Québec part of a Quebec invoice, shown with the receipt. */
  async receiptExtras(tripId: string): Promise<Record<string, unknown> | null> {
    const tx = (await this.db.query(`SELECT * FROM qc_sales_transactions WHERE trip_id = $1 AND kind = 'invoice'`, [tripId])).rows[0];
    if (!tx) return null;
    const ok = tx.status === 'transmitted';
    return {
      qc_transaction: {
        sev_number: Number(tx.sev_number),
        device_id: tx.device_id,
        recorded_at: tx.created_at,
        status: tx.status,
        simulated: tx.simulated,
        rq_transaction_id: ok ? tx.rq_transaction_id : null,
        rq_processed_at: ok ? tx.rq_processed_at : null,
        /** Printed instead of the MEV-WEB details when the transaction has not reached Revenu Québec yet. */
        notice: tx.simulated ? 'SIMULATION – NON TRANSMIS À REVENU QUÉBEC' : ok ? null : 'PROBLÈME DE COMMUNICATION',
        qr_url: ok ? tx.qr_url : null,
        qr_png: ok && tx.qr_url ? await QRCode.toDataURL(tx.qr_url, { margin: 1, width: 240 }) : null,
        online_link_label: 'Consulter la facture en ligne',
      },
    };
  }

  /** Going online opens a shift (the SEV user "logs in"); going offline closes it. */
  async shiftChanged(driverId: string, online: boolean) {
    if (online) {
      await this.db.query(`INSERT INTO driver_shifts (driver_id) VALUES ($1) ON CONFLICT (driver_id) WHERE ended_at IS NULL DO NOTHING`, [driverId]);
    } else {
      await this.db.query(`UPDATE driver_shifts SET ended_at = now() WHERE driver_id = $1 AND ended_at IS NULL`, [driverId]);
    }
  }
}
