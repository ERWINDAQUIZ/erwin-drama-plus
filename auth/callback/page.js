import { getSupabase } from "../client.js";

const message = document.getElementById("callback-message");
const signInLink = document.getElementById("callback-sign-in");

async function finishAuth() {
  const params = new URLSearchParams(window.location.search);
  if (params.get("error") || params.get("error_description")) {
    message.textContent = "This confirmation link is invalid or expired. Request a new link by signing up again, or sign in if your account is already confirmed.";
    signInLink.hidden = false;
    return;
  }

  const code = params.get("code");
  if (!code) {
    message.textContent = "No confirmation code was found. Request a new confirmation link and try again.";
    signInLink.hidden = false;
    return;
  }

  try {
    const supabase = await getSupabase();
    const { error } = await supabase.auth.exchangeCodeForSession(code);
    if (error) throw error;
    window.location.replace("/membership/");
  } catch {
    message.textContent = "We could not verify this link. It may have expired; request a new one or sign in if your account is already active.";
    signInLink.hidden = false;
  }
}

void finishAuth();
