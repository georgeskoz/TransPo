"use client";
import Link from "next/link";
import { useState } from "react";
import { errorText, type InspectionRecord } from "@transpo/client";
import { adminClient } from "../api";
import { tag, useLang } from "../i18n";

/** Date and time in the portal language. */
export function useWhen() {
  const { lang } = useLang();
  return (s: string | null | undefined) => (s ? new Date(s).toLocaleString(tag(lang), { dateStyle: "medium", timeStyle: "short" }) : "—");
}

/** The items marked defective, by name. */
export function DefectItems({ r }: { r: InspectionRecord }) {
  const { t } = useLang();
  const bad = r.items.filter((i) => i.status === "defect").map((i) => t.insp.items[i.code] ?? i.code);
  return <>{bad.length ? bad.join(", ") : "—"}</>;
}

/** One record: when, result, defects, the signed text on demand, and the staff follow-up for defect reports. */
export function InspectionRow({ r, showDriver, onChanged }: { r: InspectionRecord; showDriver?: boolean; onChanged?: (msg: string) => void }) {
  const { lang, t } = useLang();
  const x = t.insp;
  const when = useWhen();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);

  async function review() {
    const note = window.prompt(x.reviewPrompt, r.review_note ?? "");
    if (note === null) return;
    setBusy(true);
    try {
      await adminClient().admin.reviewInspection(r.id, note.trim() || undefined);
      onChanged?.(x.saved);
    } catch (e) { onChanged?.(t.common.error(errorText(e, lang))); } finally { setBusy(false); }
  }

  return (
    <>
      <tr>
        <td>{when(r.certified_at)}</td>
        {showDriver ? <td><Link href={`/driver?id=${r.driver_id}`}>{r.driver_name}</Link></td> : null}
        <td>{r.plate}</td>
        <td>
          <span className={`status ${r.result === "passed" ? "completed" : "cancelled"}`}>{r.result === "passed" ? x.passed : x.withDefects}</span>
          {r.valid_until ? <div className="sub">{x.validUntil(when(r.valid_until))}</div> : null}
        </td>
        <td><DefectItems r={r} />{r.defect_note ? <div className="sub" style={{ whiteSpace: "pre-wrap" }}>{r.defect_note}</div> : null}</td>
        <td>
          {r.result === "defects" ? (
            <>
              {r.reviewed_at ? <div className="sub">{x.reviewed(r.reviewed_by_name ?? "—", when(r.reviewed_at))}{r.review_note ? ` · ${r.review_note}` : ""}</div> : null}
              <button className="secondary" disabled={busy} onClick={review}>{x.review}</button>{" "}
            </>
          ) : null}
          <button className="secondary" onClick={() => setOpen(!open)}>{open ? x.hideText : x.showText}</button>
        </td>
      </tr>
      {open ? (
        <tr>
          <td colSpan={showDriver ? 6 : 5} style={{ whiteSpace: "pre-wrap", background: "var(--bg, #f8fafc)" }}>
            <div className="sub">{x.textVersion(r.text_version, r.locale)}</div>
            {r.certificate_text}
          </td>
        </tr>
      ) : null}
    </>
  );
}

/** Table head for InspectionRow. */
export function InspectionHead({ showDriver }: { showDriver?: boolean }) {
  const { t } = useLang();
  const c = t.insp.cols;
  return <thead><tr><th>{c.when}</th>{showDriver ? <th>{c.driver}</th> : null}<th>{c.plate}</th><th>{c.result}</th><th>{c.items}</th><th>{c.follow}</th></tr></thead>;
}
