"use client";
import { useEffect, useState } from "react";
import { errorText, type RatedSide, type RatingReasonText } from "@transpo/client";
import { adminClient } from "../api";
import { useStaffRole } from "../auth-guard";
import { useLang } from "../i18n";

type Row = RatingReasonText & { id?: string; key: string };
let n = 0;
const rows = (l: (RatingReasonText & { id?: string })[]): Row[] => l.map((r) => ({ ...r, key: r.id ?? `new-${n++}` }));
const plain = (l: Row[]) => l.map(({ id, fr, en }) => ({ ...(id ? { id } : {}), fr: fr.trim(), en: en.trim() }));

/**
 * The reasons people choose from in the apps when they give fewer than 5 stars. Admins add, rename, remove
 * and reorder them; the apps show the new list right away, and past ratings keep their wording.
 */
export function ReasonsCards() {
  const { lang, t } = useLang();
  const role = useStaffRole();
  const [data, setData] = useState<{ driver: RatingReasonText[]; customer: RatingReasonText[]; max: number }>();
  const [error, setError] = useState<string>();
  useEffect(() => { adminClient().admin.ratingReasons().then(setData).catch((e) => setError(errorText(e, lang))); }, [lang]);
  if (error) return <div className="banner danger">{error}</div>;
  if (!data) return null;
  const canEdit = role === "admin" || role === "super_admin";
  return (
    <>
      <h2 style={{ marginTop: 28 }}>{t.ratings.reasonsTitle}</h2>
      <p className="sub">{t.ratings.reasonsIntro(data.max)}</p>
      {(["driver", "customer"] as const).map((side) => <ReasonsList key={side} side={side} initial={data[side]} max={data.max} canEdit={canEdit} />)}
    </>
  );
}

function ReasonsList({ side, initial, max, canEdit }: { side: RatedSide; initial: RatingReasonText[]; max: number; canEdit: boolean }) {
  const { lang, t } = useLang();
  const x = t.ratings;
  const [saved, setSaved] = useState<Row[]>(() => rows(initial));
  const [list, setList] = useState<Row[]>(saved);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<{ tone: "" | "danger"; text: string }>();
  const dirty = JSON.stringify(plain(list)) !== JSON.stringify(plain(saved));
  const complete = list.every((r) => r.fr.trim() && r.en.trim());

  const change = (l: Row[]) => { setNotice(undefined); setList(l); };
  const edit = (key: string, patch: Partial<RatingReasonText>) => change(list.map((r) => (r.key === key ? { ...r, ...patch } : r)));
  function move(i: number, by: -1 | 1) {
    const l = [...list];
    [l[i], l[i + by]] = [l[i + by]!, l[i]!];
    change(l);
  }
  async function save() {
    setBusy(true); setNotice(undefined);
    try {
      const r = rows((await adminClient().admin.setRatingReasons(side, plain(list))).reasons);
      setSaved(r); setList(r); setNotice({ tone: "", text: x.reasonsSaved });
    } catch (e) { setNotice({ tone: "danger", text: errorText(e, lang) }); } finally { setBusy(false); }
  }

  return (
    <div className="card">
      <h2>{x.reasonsOf[side]}</h2>
      <table>
        <thead><tr><th>{x.reasonFr}</th><th>{x.reasonEn}</th>{canEdit ? <th></th> : null}</tr></thead>
        <tbody>
          {list.map((r, i) => (
            <tr key={r.key}>
              {(["fr", "en"] as const).map((l) => (
                <td key={l}>{canEdit
                  ? <input type="text" maxLength={60} style={{ width: "100%", minWidth: 130 }} value={r[l]} disabled={busy} aria-label={`${l === "fr" ? x.reasonFr : x.reasonEn} ${i + 1}`} onChange={(e) => edit(r.key, { [l]: e.target.value })} />
                  : r[l]}</td>
              ))}
              {canEdit ? (
                <td style={{ whiteSpace: "nowrap" }}>
                  <button className="secondary" disabled={busy || i === 0} aria-label={`${x.moveUp} ${i + 1}`} title={x.moveUp} onClick={() => move(i, -1)}>↑</button>{" "}
                  <button className="secondary" disabled={busy || i === list.length - 1} aria-label={`${x.moveDown} ${i + 1}`} title={x.moveDown} onClick={() => move(i, 1)}>↓</button>{" "}
                  <button className="secondary" disabled={busy} aria-label={`${x.removeReason} ${i + 1}`} onClick={() => change(list.filter((y) => y.key !== r.key))}>{x.removeReason}</button>
                </td>
              ) : null}
            </tr>
          ))}
          {list.length === 0 ? <tr><td colSpan={3}>{x.noReasons}</td></tr> : null}
        </tbody>
      </table>
      {notice ? <div className={`banner ${notice.tone}`.trim()} style={{ marginTop: 12 }}>{notice.text}</div> : null}
      {canEdit ? (
        <div className="row" style={{ marginTop: 12 }}>
          <button className="secondary" disabled={busy || list.length >= max} onClick={() => change([...list, ...rows([{ fr: "", en: "" }])])}>{x.addReason}</button>
          {dirty ? (
            <>
              <button disabled={busy || !complete} onClick={() => void save()}>{t.common.save}</button>
              <button className="secondary" disabled={busy} onClick={() => change(saved)}>{t.common.cancel}</button>
            </>
          ) : null}
        </div>
      ) : null}
      {dirty && !complete ? <p className="err">{x.reasonBothLanguages}</p> : null}
    </div>
  );
}
