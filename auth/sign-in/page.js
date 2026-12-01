import { getRequestedNextPath, getSupabase } from "../client.js";

const form = document.getElementById("sign-in-form");
const message = document.getElementById("auth-message");
const submitButton = form.querySelector('button[type="submit"]');
const destination = getRequestedNextPath("/membership/");

function showMessage(text, tone = "error") {
  message.textContent = text;
  message.dataset.tone = tone;
}

function getSignInErrorMessage(error) {
  if (error?.code === "email_not_confirmed") return "Please confirm your email address using the link we sent before signing in.";
  if (error?.status === 429 || error?.code === "over_request_rate_limit") return "Too many attempts. Wait a moment, then try again.";
  if (error?.code === "invalid_credentials" || error?.status === 400 || error?.status === 401) return "Invalid email or password.";
  return "Sign-in is temporarily unavailable. Please try again.";
}

async function redirectIfSignedIn() {
  try {
    const supabase = await getSupabase();
    const { data, error } = await supabase.auth.getUser();
    if (!error && data.user) window.location.replace(destination);
  } catch {
    showMessage("Authentication is temporarily unavailable. Please try again later.");
  }
}

form.addEventListener("submit", async (event) => {
  event.preventDefault();
  if (!form.reportValidity()) return;
  submitButton.disabled = true;
  submitButton.textContent = "Signing in…";
  message.textContent = "";
  delete message.dataset.tone;

  try {
    const supabase = await getSupabase();
    const values = new FormData(form);
    const { error } = await supabase.auth.signInWithPassword({
      email: String(values.get("email")).trim(),
      password: String(values.get("password")),
    });
    if (error) {
      showMessage(getSignInErrorMessage(error));
      return;
    }
    window.location.replace(destination);
  } catch {
    showMessage("Sign-in is temporarily unavailable. Please try again later.");
  } finally {
    submitButton.disabled = false;
    submitButton.textContent = "Sign in";
  }
});

void redirectIfSignedIn();
