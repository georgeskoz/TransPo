/**
 * Legal documents riders and drivers accept: which ones, which version, for whom.
 *
 * The texts are in docs/legal/ (French and English, one Markdown file each); `scripts/build-legal.mjs`
 * copies them into legal-texts.ts for the apps and the public web pages. Changing a text means giving it
 * a new `version` here: everyone it applies to is then asked to accept it again.
 *
 * DRAFTS: every document is to be reviewed by a Quebec lawyer before launch. Not legal advice.
 */

export type LegalDocId =
  | 'terms-rider'
  | 'privacy-qc'
  | 'privacy-ca'
  | 'terms-driver-qc'
  | 'terms-driver-ca'
  | 'driver-contract-qc';

export type LegalRole = 'rider' | 'driver';
/** 'qc' = Quebec (Pro Taxi), 'other' = Ontario and the rest of Canada, 'all' = everywhere. */
export type LegalMarketGroup = 'qc' | 'other';

export interface LegalDoc {
  id: LegalDocId;
  /** Date of the version in force, e.g. '2026-12-09'. A new date re-prompts everyone it applies to. */
  version: string;
  title: { fr: string; en: string };
  roles: LegalRole[];
  markets: LegalMarketGroup | 'all';
}

export const LEGAL_DOCS: LegalDoc[] = [
  {
    id: 'terms-rider', version: '2026-12-09', roles: ['rider'], markets: 'all',
    title: { fr: 'Conditions d’utilisation (passagers et expéditeurs)', en: 'Terms of Use (riders and senders)' },
  },
  {
    id: 'privacy-qc', version: '2026-12-09', roles: ['rider', 'driver'], markets: 'qc',
    title: { fr: 'Politique de confidentialité (Québec)', en: 'Privacy Policy (Quebec)' },
  },
  {
    id: 'privacy-ca', version: '2026-12-09', roles: ['rider', 'driver'], markets: 'other',
    title: { fr: 'Politique de confidentialité (Ontario et reste du Canada)', en: 'Privacy Policy (Ontario and rest of Canada)' },
  },
  {
    id: 'terms-driver-qc', version: '2026-12-09', roles: ['driver'], markets: 'qc',
    title: { fr: 'Conditions des chauffeurs et livreurs (Québec)', en: 'Driver and Courier Terms (Quebec)' },
  },
  {
    id: 'terms-driver-ca', version: '2026-12-09', roles: ['driver'], markets: 'other',
    title: { fr: 'Conditions des chauffeurs et livreurs (Ontario et reste du Canada)', en: 'Driver and Courier Terms (Ontario and rest of Canada)' },
  },
  {
    id: 'driver-contract-qc', version: '2026-12-09', roles: ['driver'], markets: 'qc',
    title: { fr: 'Contrat chauffeur : TransPo, Pro Taxi et le chauffeur', en: 'Driver Contract: TransPo, Pro Taxi and the Driver' },
  },
];

/** Quebec markets (CA-QC, CA-QC-GATINEAU, …) get the Quebec documents; everything else the others. */
export function marketGroup(market?: string | null): LegalMarketGroup {
  return market && /^CA-QC\b/i.test(market) ? 'qc' : 'other';
}

/** The documents a rider or driver of this market must have accepted. */
export function requiredLegalDocs(role: LegalRole, market?: string | null): LegalDoc[] {
  const group = marketGroup(market);
  return LEGAL_DOCS.filter((d) => d.roles.includes(role) && (d.markets === 'all' || d.markets === group));
}

/** Required documents whose current version this person has not accepted yet (new account or new version). */
export function pendingLegalDocs(
  role: LegalRole,
  market: string | null | undefined,
  accepted: { document: string; version: string }[],
): LegalDoc[] {
  return requiredLegalDocs(role, market).filter((d) => !accepted.some((a) => a.document === d.id && a.version === d.version));
}

export function legalDoc(id: string): LegalDoc | undefined {
  return LEGAL_DOCS.find((d) => d.id === id);
}

export { LEGAL_TEXTS, type LegalText } from './legal-texts';
import { LEGAL_TEXTS } from './legal-texts';

/** The document's text in this language (Markdown). French is the reference version in Quebec. */
export function legalText(id: LegalDocId, locale: 'fr' | 'en'): string {
  return LEGAL_TEXTS[id][locale].body;
}

/** Path of the document's page, in the apps (expo-router) and on the public web site. */
export function legalPath(id: LegalDocId): string {
  return `/legal/${id}`;
}
