import { getSupabase, getSupabaseConfig } from "../client.js";

const form = document.getElementById("forgot-password-form");
const message = document.getElementById("forgot-message");
const submitButton = form.querySelector('button[type="submit"]');

function showMessage(text, tone = "error") {
  message.textContent = text;
  message.dataset.tone = tone;
}

form.addEventListener("submit", async (event) => {
  event.preventDefault();
  if (!form.reportValidity()) return;

  submitButton.disabled = true;
  submitButton.textContent = "Sending link…";
  message.textContent = "";
  delete message.dataset.tone;

  try {
    const [supabase, config] = await Promise.all([getSupabase(), getSupabaseConfig()]);
    const values = new FormData(form);
    const email = String(values.get("email")).trim();
    const redirectTo = config.passwordRecoveryRedirectUrl || new URL("/auth/reset-password/", window.location.origin).href;
    const { error } = await supabase.auth.resetPasswordForEmail(email, { redirectTo });

    if (error) {
      if (error.status === 429 || error.code === "over_request_rate_limit") {
        showMessage("Too many reset requests. Wait a moment, then try again.");
      } else {
        showMessage("We couldn’t send a reset link right now. Please try again later.");
      }
      return;
    }

    form.reset();
    showMessage("If an account exists for that email, a password reset link has been sent.", "success");
  } catch {
    showMessage("Password recovery is temporarily unavailable. Please try again later.");
  } finally {
    submitButton.disabled = false;
    submitButton.textContent = "Send reset link";
  }
});
