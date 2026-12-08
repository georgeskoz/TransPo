"use client";
import { createClient } from "@transpo/client";

/** Browser-side API client. The admin token is kept in this browser's localStorage only. */
export function adminClient() {
  const base = process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:3000";
  return createClient({
    baseUrl: base,
    fetchImpl: (input, init) =>
      fetch(input, { ...init, headers: { ...(init?.headers as Record<string, string>), "x-admin-token": localStorage.getItem("transpo-admin-token") ?? "" } }),
  });
}
