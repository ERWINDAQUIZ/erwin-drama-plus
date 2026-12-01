module.exports = (request, response) => {
  response.setHeader("Cache-Control", "no-store, max-age=0, must-revalidate");
  response.setHeader("X-Content-Type-Options", "nosniff");

  if (request.method !== "GET") {
    response.setHeader("Allow", "GET");
    return response.status(405).json({ error: "Method not allowed." });
  }

  const url = process.env.NEXT_PUBLIC_SUPABASE_URL || process.env.SUPABASE_URL;
  const key =
    process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY ||
    process.env.SUPABASE_PUBLISHABLE_KEY ||
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ||
    process.env.SUPABASE_ANON_KEY;

  if (!url || !key) {
    return response.status(503).json({ error: "Supabase is not configured." });
  }

  const redirectUrl = process.env.NEXT_PUBLIC_DEV_SUPABASE_REDIRECT_URL || null;
  const productionUrl = process.env.VERCEL_PROJECT_PRODUCTION_URL;
  const passwordRecoveryRedirectUrl = productionUrl
    ? new URL("/auth/reset-password/", `https://${productionUrl}`).href
    : null;

  return response.status(200).json({ url, key, redirectUrl, passwordRecoveryRedirectUrl });
};
