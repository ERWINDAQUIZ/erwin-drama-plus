import { createClient } from "https://esm.sh/@supabase/supabase-js@2.95.0";

let configPromise;
let clientPromise;

export function getSupabaseConfig() {
  if (!configPromise) {
    configPromise = fetch("/api/admin-config", { cache: "no-store" }).then(async (response) => {
      if (!response.ok) throw new Error("Supabase configuration is unavailable.");
      const config = await response.json();
      if (!config.url || !config.key) throw new Error("Supabase configuration is incomplete.");
      return config;
    }).catch((error) => {
      configPromise = null;
      throw error;
    });
  }
  return configPromise;
}

export function getSupabase() {
  if (!clientPromise) {
    clientPromise = getSupabaseConfig().then(({ url, key }) => createClient(url, key, {
      auth: {
        autoRefreshToken: true,
        detectSessionInUrl: false,
        flowType: "pkce",
        persistSession: true,
      },
    })).catch((error) => {
      clientPromise = null;
      throw error;
    });
  }
  return clientPromise;
}

export function getSafeNextPath(value, fallback = "/") {
  if (typeof value !== "string" || !value.startsWith("/") || value.startsWith("//")) return fallback;
  try {
    const destination = new URL(value, window.location.origin);
    if (destination.origin !== window.location.origin) return fallback;
    return `${destination.pathname}${destination.search}${destination.hash}`;
  } catch {
    return fallback;
  }
}

export function getRequestedNextPath(fallback = "/") {
  return getSafeNextPath(new URLSearchParams(window.location.search).get("next"), fallback);
}
