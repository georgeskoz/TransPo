/**
 * Server-driven onboarding forms. The Driver App renders `sections[].fields[]`; the API
 * validates submissions with `validateSubmission`; the admin verification flow uses
 * `permitFieldKeys` to know when every document is verified and taxi can be unlocked.
 */
export type Localized = string | { fr?: string; en?: string };

export interface FieldValidation {
  pattern?: string;
  options?: string[];
  max_age_days?: number;
  required_if?: Record<string, string[]>;
  reject_conditions?: string[];
  accepted_issuers?: string[];
  min_coverage_cad?: number;
}

export interface Field {
  key: string;
  label: Localized;
  input_type: 'text' | 'date' | 'file_upload' | 'checkbox' | 'select';
  required: boolean;
  /** Field produces a driver_permits row that an admin must verify. */
  permit?: boolean;
  validation?: FieldValidation;
  ai_ocr?: { enabled: boolean; extract_fields: string[] };
}

export interface OnboardingSchema {
  jurisdiction_code: string;
  driver_class: 'taxi_and_delivery' | 'delivery_only';
  capabilities_granted: { can_drive_taxi: boolean; can_deliver_parcel: boolean };
  /** Dispatch permits granted once every permit field is verified, e.g. 'CA-QC:taxi'. */
  grants_permits: string[];
  sections: { id: string; title: Localized; fields: Field[] }[];
}

/** Value submitted per field. File uploads carry the document's issue date for age rules. */
export type SubmissionValue =
  | string
  | boolean
  | { storage_key: string; issued_at?: string; ocr?: Record<string, unknown> };

export interface FieldError {
  key: string;
  code: 'required' | 'pattern' | 'option' | 'too_old' | 'must_accept' | 'condition_rejected'
    /** Set by the API when it stores the uploaded documents. */
    | 'upload_missing' | 'file_too_large' | 'invalid_storage_key';
}

const DAY_MS = 86_400_000;

function isRequired(f: Field, sub: Record<string, SubmissionValue | undefined>): boolean {
  if (f.required) return true;
  const cond = f.validation?.required_if;
  if (!cond) return false;
  return Object.entries(cond).some(([k, values]) => typeof sub[k] === 'string' && values.includes(sub[k] as string));
}

export function validateSubmission(
  schema: OnboardingSchema, sub: Record<string, SubmissionValue | undefined>, now: Date = new Date(),
): FieldError[] {
  const errors: FieldError[] = [];
  for (const f of schema.sections.flatMap((s) => s.fields)) {
    const v = sub[f.key];
    const empty = v === undefined || v === '' || (f.input_type !== 'checkbox' && v === false);
    if (empty) {
      if (isRequired(f, sub)) errors.push({ key: f.key, code: 'required' });
      continue;
    }
    const val = f.validation ?? {};
    if (f.input_type === 'checkbox' && f.required && v !== true) errors.push({ key: f.key, code: 'must_accept' });
    if (typeof v === 'string' && val.pattern && !new RegExp(val.pattern).test(v.replace(/\s/g, '').toUpperCase())) {
      errors.push({ key: f.key, code: 'pattern' });
    }
    if (typeof v === 'string' && val.options && !val.options.includes(v)) errors.push({ key: f.key, code: 'option' });
    if (typeof v === 'object' && v && 'storage_key' in v) {
      if (v.issued_at !== undefined && !/^\d{4}-\d{2}-\d{2}/.test(v.issued_at)) errors.push({ key: f.key, code: 'pattern' });
      else if (val.max_age_days && !v.issued_at) errors.push({ key: f.key, code: 'required' }); // age rules need the issue date
      else if (val.max_age_days && v.issued_at && now.getTime() - Date.parse(v.issued_at) > val.max_age_days * DAY_MS) {
        errors.push({ key: f.key, code: 'too_old' });
      }
      const conds = v.ocr?.conditions;
      if (val.reject_conditions && Array.isArray(conds) && conds.some((c) => val.reject_conditions!.includes(String(c)))) {
        errors.push({ key: f.key, code: 'condition_rejected' });
      }
    }
  }
  return errors;
}

/** Keys of documents that must be verified before `grants_permits` are given. */
export function permitFieldKeys(schema: OnboardingSchema, sub: Record<string, SubmissionValue | undefined> = {}): string[] {
  return schema.sections.flatMap((s) => s.fields).filter((f) => f.permit && isRequired(f, sub)).map((f) => f.key);
}

/** True when every required permit document has a verified, unexpired record. */
export function allPermitsVerified(
  schema: OnboardingSchema,
  permits: { permit_type: string; verified_status: string; expires_at?: string | null }[],
  sub: Record<string, SubmissionValue | undefined> = {},
  now: Date = new Date(),
): boolean {
  return permitFieldKeys(schema, sub).every((key) =>
    permits.some((p) => p.permit_type === key && p.verified_status === 'verified' && (!p.expires_at || Date.parse(p.expires_at) > now.getTime())),
  );
}

/** Pick the label for the driver's language, falling back to the other one. */
export function localize(l: Localized, locale: 'fr' | 'en'): string {
  if (typeof l === 'string') return l;
  return l[locale] ?? l.fr ?? l.en ?? '';
}
export * from './inspection';
