"use client";
import { createContext, useCallback, useContext, useEffect, useState } from "react";
import { localeFromTag } from "@transpo/client";
import { PORTAL_STRINGS, type PortalStrings } from "../i18n/strings";

export type Lang = "fr" | "en";
const KEY = "transpo-admin-lang";

const Ctx = createContext<{ lang: Lang; setLang: (l: Lang) => void; t: PortalStrings }>({
  lang: "fr", setLang: () => undefined, t: PORTAL_STRINGS.fr,
});

/**
 * The portal's language: French by default (Quebec launch), English when the browser is set to
 * English, and whatever the person last picked with the FR / EN button (kept in this browser).
 */
export function LangProvider({ children }: { children: React.ReactNode }) {
  const [lang, setLangState] = useState<Lang>("fr");
  useEffect(() => {
    const saved = localStorage.getItem(KEY);
    setLangState(saved === "fr" || saved === "en" ? saved : localeFromTag(navigator.language));
  }, []);
  useEffect(() => { document.documentElement.lang = lang === "en" ? "en-CA" : "fr-CA"; }, [lang]);
  const setLang = useCallback((l: Lang) => { localStorage.setItem(KEY, l); setLangState(l); }, []);
  return <Ctx.Provider value={{ lang, setLang, t: PORTAL_STRINGS[lang] }}>{children}</Ctx.Provider>;
}

export const useLang = () => useContext(Ctx);

/** BCP 47 tag for dates and numbers. */
export const tag = (lang: Lang) => (lang === "en" ? "en-CA" : "fr-CA");

export function LangSwitch() {
  const { lang, setLang, t } = useLang();
  return (
    <button type="button" className="secondary" aria-label={t.nav.switchLabel} lang={lang === "fr" ? "en" : "fr"}
      onClick={() => setLang(lang === "fr" ? "en" : "fr")}>{t.nav.switchTo}</button>
  );
}
