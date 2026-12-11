"use client";
import { createClient, type Session, type SessionStore, type TransPoClient } from "@transpo/client";
import { DEMO_MODE } from "../demo/mode";

/** Demo sessions are kept apart, so a demo sign-in never looks like a real one. */
const KEY = DEMO_MODE ? "transpo-admin-demo-session" : "transpo-admin-session";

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

/** The sample-data server is loaded only in demo mode, so production pages never download it. */
const demoFetch: typeof fetch = async (input, init) => (await import("../demo/api")).demoFetch(input, init);

/** Browser-side API client, signed in as staff. In demo mode it talks to the sample data in demo/api.ts. */
export function adminClient(): TransPoClient {
  client ??= createClient(DEMO_MODE
    ? { baseUrl: "https://demo.transpo.invalid", role: "admin", store: browserStore, fetchImpl: demoFetch }
    : { baseUrl: process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:3000", role: "admin", store: browserStore });
  return client;
}
