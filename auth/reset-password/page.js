import { getSupabase } from "../client.js";

const form = document.getElementById("reset-password-form");
const status = document.getElementById("reset-status");
const message = document.getElementById("reset-message");
const retryLink = document.getElementById("request-reset-link");
const submitButton = form.querySelector('button[type="submit"]');

function showMessage(text, tone = "error") {
  message.textContent = text;
  message.dataset.tone = tone;
}

function showUnavailable(text) {
  status.textContent = text;
  status.hidden = false;
  form.hidden = true;
  retryLink.hidden = false;
}

function showPasswordForm() {
  status.hidden = true;
  retryLink.hidden = true;
  form.hidden = false;
}

async function prepareReset() {
  const params = new URLSearchParams(window.location.search);
  if (params.has("error") || params.has("error_description")) {
    showUnavailable("This password reset link is invalid or expired. Request another link to continue.");
    return;
  }

  const supabase = await getSupabase();
  const code = params.get("code");
  if (code) {
    const { data, error } = await supabase.auth.exchangeCodeForSession(code);
    if (error || !data.session) {
      showUnavailable("This password reset link is invalid or expired. Request another link to continue.");
      return;
    }
    window.history.replaceState(null, document.title, window.location.pathname);
  } else {
    const { data, error } = await supabase.auth.getSession();
    if (error) {
      showUnavailable("We couldn’t verify your reset session. Request another link to continue.");
      return;
    }
    if (!data.session) {
      showUnavailable("Open the password reset link from your email, or request another link to continue.");
      return;
    }
  }

  showPasswordForm();
}

form.addEventListener("submit", async (event) => {
  event.preventDefault();
  if (!form.reportValidity()) return;

  const values = new FormData(form);
  const password = String(values.get("new-password"));
  const confirmation = String(values.get("confirm-password"));
  if (password !== confirmation) {
    showMessage("The passwords do not match.");
    return;
  }

  submitButton.disabled = true;
  submitButton.textContent = "Saving password…";
  message.textContent = "";
  delete message.dataset.tone;

  try {
    const supabase = await getSupabase();
    const { error } = await supabase.auth.updateUser({ password });
    if (error) {
      if (error.code === "weak_password" || error.code === "password_too_short") {
        showMessage("Choose a stronger password with at least 8 characters.");
      } else if (error.code === "same_password") {
        showMessage("Choose a password that is different from your current password.");
      } else {
        showMessage("We couldn’t update your password. Request a new reset link and try again.");
      }
      return;
    }

    window.location.replace("/membership/");
  } catch {
    showMessage("We couldn’t update your password. Request a new reset link and try again.");
  } finally {
    submitButton.disabled = false;
    submitButton.textContent = "Save new password";
  }
});

void prepareReset().catch(() => {
  showUnavailable("We couldn’t verify your reset link. Request another link to continue.");
});
