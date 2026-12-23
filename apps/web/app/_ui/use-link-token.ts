"use client";

import { useEffect, useState } from "react";

/** Reads the one-time code after the # in the address, then removes it from the address bar and history. */
export function useLinkToken(): string | null | undefined {
  const [token, setToken] = useState<string | null>();
  useEffect(() => {
    const value = window.location.hash.slice(1);
    if (value) window.history.replaceState(null, "", window.location.pathname);
    // Keeps the first value when React runs this effect twice during development.
    setToken((current) => current || value || null);
  }, []);
  return token;
}
