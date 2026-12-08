"use client";
import { useEffect, useState } from "react";

export function TokenBox() {
  const [v, setV] = useState("");
  useEffect(() => setV(localStorage.getItem("transpo-admin-token") ?? ""), []);
  return (
    <input
      type="password"
      placeholder="Jeton admin"
      aria-label="Admin token"
      value={v}
      onChange={(e) => { setV(e.target.value); localStorage.setItem("transpo-admin-token", e.target.value); }}
    />
  );
}
