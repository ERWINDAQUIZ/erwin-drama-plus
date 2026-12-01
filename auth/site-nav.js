import { getSupabase } from "./client.js";

const actionLink = document.getElementById("auth-action");
const navRight = actionLink?.parentElement;

if (actionLink && navRight) {
  try {
    const supabase = await getSupabase();
    let logoutButton = null;

    function renderUser(user) {
      if (user) {
        actionLink.href = "/membership/";
        actionLink.textContent = "Membership";
        if (!logoutButton) {
          logoutButton = document.createElement("button");
          logoutButton.className = "pill";
          logoutButton.id = "auth-logout";
          logoutButton.type = "button";
          logoutButton.textContent = "Log out";
          logoutButton.addEventListener("click", async () => {
            logoutButton.disabled = true;
            const { error } = await supabase.auth.signOut({ scope: "local" });
            if (error) {
              logoutButton.disabled = false;
              window.showToast?.("Could not sign out. Please try again.");
              return;
            }
            window.location.assign("/");
          });
          navRight.append(logoutButton);
        }
      } else {
        actionLink.href = "/auth/sign-in/";
        actionLink.textContent = "Sign In";
        logoutButton?.remove();
        logoutButton = null;
      }
    }

    const { data, error } = await supabase.auth.getUser();
    renderUser(error ? null : data.user);
    supabase.auth.onAuthStateChange((_event, session) => renderUser(session?.user ?? null));
  } catch {
    actionLink.href = "/auth/sign-in/";
    actionLink.textContent = "Sign In";
  }
}
