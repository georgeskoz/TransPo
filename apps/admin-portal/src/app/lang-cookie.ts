import { cookies, headers } from "next/headers";
import { localeFromTag } from "@transpo/client";

import { LANG_COOKIE, type Lang } from "./lang";

/**
 * Server side: the language to render. The FR / EN choice (cookie) wins, else the browser's
 * language (English when it asks for English first), else French (Quebec launch).
 */
export async function serverLang(): Promise<Lang> {
  const c = (await cookies()).get(LANG_COOKIE)?.value;
  if (c === "fr" || c === "en") return c;
  return localeFromTag((await headers()).get("accept-language")?.split(",")[0]);
}

/** Legal pages: ?lang=en|fr in the address first, then the same rule. */
export async function pageLang(param: string | undefined): Promise<Lang> {
  return param === "en" || param === "fr" ? param : serverLang();
}
