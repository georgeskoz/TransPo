"use client";
import { createContext, useCallback, useContext, useEffect, useState } from "react";
import { usePathname, useRouter } from "next/navigation";
import { PORTAL_STRINGS, type PortalStrings } from "../i18n/strings";
import { LANG_COOKIE, type Lang } from "./lang";

export type { Lang } from "./lang";
const KEY = "transpo-admin-lang"; // older builds kept the choice only here

const Ctx = createContext<{ lang: Lang; setLang: (l: Lang) => void; showLang: (l: Lang) => void; t: PortalStrings }>({
  lang: "fr", setLang: () => undefined, showLang: () => undefined, t: PORTAL_STRINGS.fr,
});

function remember(l: Lang) {
  try { localStorage.setItem(KEY, l); } catch { /* private mode */ }
  document.cookie = `${LANG_COOKIE}=${l}; path=/; max-age=31536000; samesite=lax`;
}

/**
 * The portal's language. The server already renders it (cookie, else the browser's language,
 * French by default), so the page never shows French first and then flips, and a click on FR / EN
 * works from the first paint. The last choice is kept in a cookie for a year.
 *
 * Legal pages carry their language in the address (?lang=en, the links in the apps and on the
 * website): FR / EN there also changes the address, so the document itself switches.
 */
export function LangProvider({ initial, children }: { initial: Lang; children: React.ReactNode }) {
  const [lang, setLangState] = useState<Lang>(initial);
  const path = usePathname();
  const router = useRouter();
  useEffect(() => {
    // A choice made before the cookie existed (kept in this browser only): carry it over once.
    const saved = (() => { try { return localStorage.getItem(KEY); } catch { return null; } })();
    if (!document.cookie.includes(`${LANG_COOKIE}=`) && (saved === "fr" || saved === "en")) { remember(saved); setLangState(saved); }
  }, []);
  useEffect(() => { document.documentElement.lang = lang === "en" ? "en-CA" : "fr-CA"; }, [lang]);
  const setLang = useCallback((l: Lang) => {
    remember(l);
    setLangState(l);
    if (path === "/legal" || path.startsWith("/legal/")) router.replace(`${path}?lang=${l}`);
  }, [path, router]);
  return <Ctx.Provider value={{ lang, setLang, showLang: setLangState, t: PORTAL_STRINGS[lang] }}>{children}</Ctx.Provider>;
}

/** On a page whose language comes from its address: shows that language on FR / EN without saving it. */
export function ShowLang({ lang }: { lang: Lang }) {
  const { showLang } = useLang();
  useEffect(() => { showLang(lang); }, [lang, showLang]);
  return null;
}

export const useLang = () => useContext(Ctx);

/** BCP 47 tag for dates and numbers. */
export const tag = (lang: Lang) => (lang === "en" ? "en-CA" : "fr-CA");

/** FR | EN segmented switch (top bar, sign-in band). */
export function LangPill({ dark = false }: { dark?: boolean }) {
  const { lang, setLang, t } = useLang();
  return (
    <div className={`lang-pill${dark ? " dark" : ""}`} role="radiogroup" aria-label={t.nav.switchLabel}>
      {(["fr", "en"] as const).map((l) => (
        <button key={l} type="button" role="radio" aria-checked={lang === l} lang={l} className={lang === l ? "on" : undefined}
          aria-label={l === "fr" ? "Français" : "English"} onClick={() => setLang(l)}>{l.toUpperCase()}</button>
      ))}
    </div>
  );
}
