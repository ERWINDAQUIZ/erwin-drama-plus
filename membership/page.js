import { getSupabase } from "../auth/client.js";

const status = document.getElementById("member-status");
const main = document.getElementById("member-main");
const email = document.getElementById("member-email");

function requireSignIn() {
  window.location.replace("/auth/sign-in/?next=%2Fmembership%2F");
}

async function loadMemberArea() {
  try {
    const supabase = await getSupabase();
    const { data, error } = await supabase.auth.getUser();
    if (error || !data.user) {
      requireSignIn();
      return;
    }
    email.textContent = data.user.email || "Signed-in member";
    status.hidden = true;
    main.hidden = false;
    supabase.auth.onAuthStateChange((event, session) => {
      if (event === "SIGNED_OUT" || !session?.user) requireSignIn();
    });
  } catch {
    status.textContent = "We couldn’t verify your account. Please try signing in again.";
    const link = document.createElement("a");
    link.className = "text-link";
    link.href = "/auth/sign-in/?next=%2Fmembership%2F";
    link.textContent = "Return to sign in";
    status.append(" ", link);
  }
}

void loadMemberArea();
