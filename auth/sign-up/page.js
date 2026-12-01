import { getRequestedNextPath, getSupabase, getSupabaseConfig } from "../client.js";

const form = document.getElementById("sign-up-form");
const message = document.getElementById("auth-message");
const submitButton = form.querySelector('button[type="submit"]');
const destination = getRequestedNextPath("/membership/");

function showMessage(text, tone = "error") {
  message.textContent = text;
  message.dataset.tone = tone;
}

function getSignUpErrorMessage(error) {
  if (error?.code === "weak_password") return "Choose a stronger password and try again.";
  if (error?.code === "email_address_invalid") return "Enter a valid email address.";
  if (error?.code === "email_address_not_authorized") return "This project cannot send confirmation email to that address. Try another address or contact the site owner.";
  if (error?.status === 429 || error?.code === "over_email_send_rate_limit") return "Too many sign-up attempts. Wait a moment, then try again.";
  return "We could not create the account right now. Please try again.";
}

async function redirectIfSignedIn() {
  try {
    const supabase = await getSupabase();
    const { data, error } = await supabase.auth.getUser();
    if (!error && data.user) window.location.replace(destination);
  } catch {
    return;
  }
}

form.addEventListener("submit", async (event) => {
  event.preventDefault();
  if (!form.reportValidity()) return;
  const values = new FormData(form);
  const password = String(values.get("password"));
  const confirmPassword = String(values.get("confirm-password"));
  if (password !== confirmPassword) {
    showMessage("The passwords do not match.");
    return;
  }

  submitButton.disabled = true;
  submitButton.textContent = "Creating account…";
  message.textContent = "";
  delete message.dataset.tone;

  try {
    const [supabase, config] = await Promise.all([getSupabase(), getSupabaseConfig()]);
    const { data, error } = await supabase.auth.signUp({
      email: String(values.get("email")).trim(),
      password,
      options: {
        emailRedirectTo: config.redirectUrl || new URL("/auth/callback/", window.location.origin).href,
      },
    });
    if (error) {
      showMessage(getSignUpErrorMessage(error));
      return;
    }
    if (data.session) {
      window.location.replace(destination);
      return;
    }
    form.reset();
    showMessage("If this address can be registered, a confirmation link has been sent. Check your inbox to finish signing up.", "success");
  } catch {
    showMessage("Sign-up is temporarily unavailable. Please try again later.");
  } finally {
    submitButton.disabled = false;
    submitButton.textContent = "Create account";
  }
});

void redirectIfSignedIn();
