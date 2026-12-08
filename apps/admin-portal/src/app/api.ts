"use client";
import { createClient, type Session, type SessionStore, type TransPoClient } from "@transpo/client";

const KEY = "transpo-admin-session";

/** Session kept in this browser's localStorage. Access tokens last 15 minutes and refresh automatically. */
const browserStore: SessionStore = {
  load() {
    try { return JSON.parse(localStorage.getItem(KEY) ?? "null") as Session | null; } catch { return null; }
  },
  save(s) {
    if (s) localStorage.setItem(KEY, JSON.stringify(s)); else localStorage.removeItem(KEY);
    window.dispatchEvent(new Event("transpo-session"));
  },
};

let client: TransPoClient | undefined;

/** Browser-side API client, signed in as staff. */
export function adminClient(): TransPoClient {
  client ??= createClient({
    baseUrl: process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:3000",
    role: "admin",
    store: browserStore,
  });
  return client;
}
