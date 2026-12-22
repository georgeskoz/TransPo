"use client";
import { useRef, useState } from "react";
import { errorText } from "@transpo/client";
import { adminClient } from "../api";
import { useLang } from "../i18n";

const SIZE = 800;

/** The middle square of the picture, at most 800 px, as a base64 JPEG. */
async function squareJpeg(file: File): Promise<string> {
  const img = await createImageBitmap(file);
  const side = Math.min(img.width, img.height), px = Math.min(SIZE, side);
  const c = document.createElement("canvas");
  c.width = c.height = px;
  const ctx = c.getContext("2d")!;
  ctx.fillStyle = "#fff";
  ctx.fillRect(0, 0, px, px);
  ctx.drawImage(img, (img.width - side) / 2, (img.height - side) / 2, side, side, 0, 0, px, px);
  img.close();
  return c.toDataURL("image/jpeg", 0.88).split(",")[1]!;
}

/** The photo riders see once the driver accepts. Only admins change it (drivers can't). */
export function DriverPhoto({ driverId, name, url, canEdit, onDone }: { driverId: string; name: string; url: string | null | undefined; canEdit: boolean; onDone: (msg: string) => void }) {
  const { lang, t } = useLang();
  const x = t.driver.photo;
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const src = adminClient().mediaUrl(url);

  async function set(file: File | null) {
    setBusy(true); setError(undefined);
    try {
      let image: string | null = null;
      if (file) { try { image = await squareJpeg(file); } catch { setError(x.unreadable); return; } }
      await adminClient().admin.setDriverPhoto(driverId, image);
      onDone(file ? x.saved : x.removed);
    } catch (e) { setError(errorText(e, lang)); } finally { setBusy(false); if (input.current) input.current.value = ""; }
  }

  return (
    <div className="row" style={{ gap: 14, alignItems: "center", marginBottom: 12 }}>
      {src
        // eslint-disable-next-line @next/next/no-img-element
        ? <img src={src} alt={name} width={96} height={96} style={{ borderRadius: "50%", objectFit: "cover" }} />
        : <div aria-hidden style={{ width: 96, height: 96, borderRadius: "50%", background: "#E2E8F0" }} />}
      <div>
        <p className="sub" style={{ margin: "0 0 6px" }}>{src ? x.hint : x.missing}</p>
        {canEdit ? (
          <div className="row" style={{ gap: 8 }}>
            <input ref={input} type="file" accept="image/*" hidden onChange={(e) => { const f = e.target.files?.[0]; if (f) void set(f); }} />
            <button className="secondary" disabled={busy} onClick={() => input.current?.click()}>{src ? x.change : x.add}</button>
            {src ? <button className="secondary" disabled={busy} onClick={() => { if (window.confirm(x.confirmRemove)) void set(null); }}>{x.remove}</button> : null}
          </div>
        ) : null}
        {error ? <div className="banner danger">{error}</div> : null}
      </div>
    </div>
  );
}
