"use client";
import { useState } from "react";
import { ApiError, errorText } from "@transpo/client";
import { adminClient } from "../api";
import { useLang } from "../i18n";

/** Disable / enable sign-in and delete an account (requests made outside the app). Admin staff only; the API checks. */
export function AccountActions({ person, onDone }: { person: { id: string; name: string; disabled_at: string | null }; onDone: (message: string) => void }) {
  const { lang, t } = useLang();
  const x = t.people;
  const [busy, setBusy] = useState(false);
  const run = async (f: () => Promise<string>) => {
    setBusy(true);
    try { onDone(await f()); } catch (e) {
      const blockers = e instanceof ApiError && Array.isArray(e.body?.blockers) ? (e.body.blockers as { code: string }[]) : null;
      onDone(blockers ? x.blocked(blockers.map((b) => x.blockers[b.code] ?? b.code).join(", ")) : t.common.error(errorText(e, lang)));
    } finally { setBusy(false); }
  };
  const disable = () => {
    const reason = window.prompt(x.disablePrompt(person.name));
    if (!reason || reason.trim().length < 3) return;
    void run(async () => { await adminClient().admin.disableUser(person.id, reason.trim()); return x.disabledDone(person.name); });
  };
  const enable = () => run(async () => { await adminClient().admin.enableUser(person.id); return x.enabledDone(person.name); });
  const remove = () => {
    if (!window.confirm(x.deleteConfirm(person.name))) return;
    void run(async () => { await adminClient().admin.deleteUser(person.id); return x.deletedDone(person.name); });
  };
  return (
    <span style={{ display: "inline-flex", gap: 6 }}>
      {person.disabled_at
        ? <button className="secondary" disabled={busy} onClick={enable}>{x.enable}</button>
        : <button className="secondary" disabled={busy} onClick={disable}>{x.disable}</button>}
      <button className="danger" disabled={busy} onClick={remove}>{x.delete}</button>
    </span>
  );
}
