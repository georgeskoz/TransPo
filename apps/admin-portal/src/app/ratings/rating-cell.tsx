"use client";
import type { RatingSummary } from "@transpo/client";
import { tag, useLang } from "../i18n";

/** An average in a table: "4.8 ★ (27)", red "Low rating" when flagged, "—" with no rating yet. */
export function RatingCell({ r }: { r?: RatingSummary | null }) {
  const { lang, t } = useLang();
  if (!r || r.average == null) return <span className="sub">—</span>;
  const avg = r.average.toLocaleString(tag(lang), { minimumFractionDigits: 1, maximumFractionDigits: 1 });
  return (
    <span title={r.low ? t.ratings.lowHint : undefined}>
      {avg} ★ <span className="sub">({r.count})</span>
      {r.low ? <span className="pill" style={{ marginLeft: 6, background: "#fde2e1" }}>{t.ratings.low}</span> : null}
    </span>
  );
}
