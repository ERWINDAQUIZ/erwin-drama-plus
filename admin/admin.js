import { createClient } from "https://esm.sh/@supabase/supabase-js@2.95.0";

const DRAMA_FIELDS = "id,title,slug,description,publication_status,published_at,created_at,updated_at";
const EPISODE_FIELDS = "id,drama_id,season_number,episode_number,title,description,publication_status,cloudinary_public_id,published_at,created_at,updated_at";
const state = {
  supabase: null,
  user: null,
  dramas: [],
  episodes: [],
  view: "dramas",
  filter: "all",
  search: "",
};

const el = (id) => document.getElementById(id);
const loginView = el("login-view");
const dashboardView = el("dashboard-view");
const loginForm = el("login-form");
const loginMessage = el("login-message");
const dashboardMessage = el("dashboard-message");
const contentList = el("content-list");
const dramaDialog = el("drama-dialog");
const episodeDialog = el("episode-dialog");
const dramaForm = el("drama-form");
const episodeForm = el("episode-form");

function setMessage(target, message = "", tone = "") {
  target.textContent = message;
  if (tone) target.dataset.tone = tone;
  else delete target.dataset.tone;
}

function makeElement(tag, className = "", text = "") {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text) node.textContent = text;
  return node;
}

function getFriendlyError(error, action = "save") {
  if (error?.code === "23505") return "That slug or episode number is already in use.";
  if (error?.code === "23503") return "Select a drama that still exists in the catalog.";
  if (error?.code === "23514") return "This change does not meet the content requirements. Published episodes need a Cloudinary public ID.";
  if (error?.code === "42501") return "Your administrator access is missing or insufficient. Sign in again or contact the project owner.";
  return `Could not ${action} this item. Check the fields and try again.`;
}

function loginErrorMessage(error) {
  if (error?.status === 429) return "Too many attempts. Please wait a moment before trying again.";
  if (error?.code === "email_not_confirmed") return "Confirm your email address before signing in.";
  if (error?.status === 400 || error?.status === 401) return "Email or password is incorrect.";
  return "Sign-in is temporarily unavailable. Please try again.";
}

function showLogin(message = "") {
  state.user = null;
  state.dramas = [];
  state.episodes = [];
  dashboardView.hidden = true;
  loginView.hidden = false;
  setMessage(loginMessage, message, message ? "error" : "");
}

function showDashboard() {
  loginView.hidden = true;
  dashboardView.hidden = false;
  el("account-email").textContent = state.user?.email ?? "Administrator";
  el("dashboard-heading").focus?.();
}

async function denyAdminAccess(message) {
  if (state.supabase) await state.supabase.auth.signOut({ scope: "local" });
  showLogin(message);
}

async function verifyAdminAccess() {
  const { data: userData, error: userError } = await state.supabase.auth.getUser();
  if (userError || !userData.user) {
    await denyAdminAccess("Your session could not be verified. Please sign in again.");
    return false;
  }

  const { data: membership, error: membershipError } = await state.supabase
    .from("content_admins")
    .select("user_id")
    .eq("user_id", userData.user.id)
    .maybeSingle();

  if (membershipError) {
    await denyAdminAccess("We could not verify administrator access. Please try again.");
    return false;
  }
  if (!membership) {
    await denyAdminAccess("This account is not assigned administrator access.");
    return false;
  }

  state.user = userData.user;
  showDashboard();
  await loadCatalog();
  return true;
}

async function loadSupabaseConfig() {
  const response = await fetch("/api/admin-config", { cache: "no-store" });
  if (!response.ok) throw new Error("Admin configuration is unavailable.");
  const config = await response.json();
  if (!config.url || !config.key) throw new Error("Admin configuration is incomplete.");

  state.supabase = createClient(config.url, config.key, {
    auth: {
      autoRefreshToken: true,
      detectSessionInUrl: false,
      persistSession: true,
    },
  });

  state.supabase.auth.onAuthStateChange((event) => {
    if (event === "SIGNED_OUT") showLogin();
  });

  const { data, error } = await state.supabase.auth.getSession();
  if (error) throw error;
  if (data.session) await verifyAdminAccess();
}

async function loadCatalog() {
  setMessage(dashboardMessage, "Loading catalog…");
  const [dramaResult, episodeResult] = await Promise.all([
    state.supabase.from("dramas").select(DRAMA_FIELDS).order("updated_at", { ascending: false }),
    state.supabase.from("episodes").select(EPISODE_FIELDS).order("season_number", { ascending: true }).order("episode_number", { ascending: true }),
  ]);

  if (dramaResult.error || episodeResult.error) {
    const error = dramaResult.error || episodeResult.error;
    if (error.code === "42501") {
      await denyAdminAccess("Administrator access is no longer available for this account.");
      return;
    }
    setMessage(dashboardMessage, getFriendlyError(error, "load"), "error");
    return;
  }

  state.dramas = dramaResult.data ?? [];
  state.episodes = episodeResult.data ?? [];
  renderStats();
  renderCatalog();
  setMessage(dashboardMessage);
}

function renderStats() {
  el("drama-count").textContent = String(state.dramas.length);
  el("episode-count").textContent = String(state.episodes.length);
  el("published-count").textContent = String(
    [...state.dramas, ...state.episodes].filter((item) => item.publication_status === "published").length,
  );
}

function getDramaTitle(dramaId) {
  return state.dramas.find((drama) => drama.id === dramaId)?.title ?? "Drama unavailable";
}

function getVisibleItems() {
  const items = state.view === "dramas" ? state.dramas : state.episodes;
  const query = state.search.trim().toLowerCase();
  return items.filter((item) => {
    if (state.filter !== "all" && item.publication_status !== state.filter) return false;
    const searchable = [item.title, item.description, item.publication_status];
    if (state.view === "dramas") searchable.push(item.slug);
    else searchable.push(getDramaTitle(item.drama_id), `season ${item.season_number}`, `episode ${item.episode_number}`);
    return !query || searchable.join(" ").toLowerCase().includes(query);
  });
}

function makeStatusPill(status) {
  const pill = makeElement("span", "status-pill", status);
  pill.dataset.status = status;
  return pill;
}

function makeActionButton(label, action, item, extraClass = "") {
  const button = makeElement("button", `small-button ${extraClass}`.trim(), label);
  button.type = "button";
  button.dataset.action = action;
  button.dataset.id = item.id;
  return button;
}

function createCatalogCard(item) {
  const article = makeElement("article", "content-card");
  const top = makeElement("div", "content-card-top");
  const titleWrap = makeElement("div");
  const title = makeElement("h3", "", item.title);
  const metaText = state.view === "dramas"
    ? `/${item.slug}`
    : `${getDramaTitle(item.drama_id)} · Season ${item.season_number}, Episode ${item.episode_number}`;
  const meta = makeElement("p", "content-meta", metaText);
  titleWrap.append(title, meta);
  top.append(titleWrap, makeStatusPill(item.publication_status));
  article.append(top);

  const description = makeElement("p", "content-description", item.description || "No description yet.");
  article.append(description);

  const actions = makeElement("div", "content-actions");
  actions.append(makeActionButton("Edit", "edit", item));
  if (item.publication_status === "published") {
    actions.append(makeActionButton("Archive", "archive", item, "archive-action"));
  } else {
    actions.append(makeActionButton("Publish", "publish", item));
  }
  article.append(actions);
  return article;
}

function renderCatalog() {
  const items = getVisibleItems();
  contentList.replaceChildren();
  contentList.setAttribute("aria-labelledby", state.view === "dramas" ? "dramas-tab" : "episodes-tab");

  if (!items.length) {
    const empty = makeElement("div", "empty-state");
    const title = makeElement("strong", "", state.search || state.filter !== "all" ? "No matching items" : `No ${state.view} yet`);
    const copy = makeElement("span", "", state.search || state.filter !== "all" ? "Try another search or status filter." : `Add your first ${state.view === "dramas" ? "drama" : "episode"} to get started.`);
    empty.append(title, copy);
    contentList.append(empty);
    return;
  }

  for (const item of items) contentList.append(createCatalogCard(item));
}

function updateView(view) {
  state.view = view;
  state.filter = "all";
  document.querySelectorAll(".view-tab").forEach((tab) => {
    const selected = tab.dataset.view === view;
    tab.setAttribute("aria-selected", String(selected));
    tab.tabIndex = selected ? 0 : -1;
  });
  document.querySelectorAll(".filter-button").forEach((button) => button.setAttribute("aria-pressed", String(button.dataset.filter === "all")));
  el("catalog-heading").textContent = view === "dramas" ? "Dramas" : "Episodes";
  el("new-record").innerHTML = `<span aria-hidden="true">+</span> New ${view === "dramas" ? "drama" : "episode"}`;
  el("catalog-search").placeholder = view === "dramas" ? "Search dramas" : "Search episodes";
  renderCatalog();
}

function slugify(value) {
  return value.normalize("NFKD").toLowerCase().replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
}

function publishedAtFor(status, existing) {
  if (status !== "published") return existing?.published_at ?? null;
  if (existing?.publication_status === "published" && existing.published_at) return existing.published_at;
  return new Date().toISOString();
}

function setFormMessage(form, message = "") {
  setMessage(form.querySelector("[data-form-message]"), message, message ? "error" : "");
}

function openDramaEditor(drama = null) {
  dramaForm.reset();
  dramaForm.dataset.recordId = drama?.id ?? "";
  el("drama-dialog-title").textContent = drama ? "Edit drama" : "New drama";
  dramaForm.elements.title.value = drama?.title ?? "";
  dramaForm.elements.slug.value = drama?.slug ?? "";
  dramaForm.elements.slug.dataset.touched = drama ? "true" : "false";
  dramaForm.elements.description.value = drama?.description ?? "";
  dramaForm.elements.publication_status.value = drama?.publication_status ?? "draft";
  setFormMessage(dramaForm);
  dramaDialog.showModal();
  el("drama-title").focus();
}

function fillDramaOptions(selectedId = "") {
  const select = el("episode-drama");
  select.replaceChildren();
  const placeholder = document.createElement("option");
  placeholder.value = "";
  placeholder.textContent = state.dramas.length ? "Choose a drama" : "Create a drama first";
  placeholder.disabled = true;
  placeholder.selected = !selectedId;
  select.append(placeholder);
  for (const drama of state.dramas) {
    const option = document.createElement("option");
    option.value = drama.id;
    option.textContent = drama.title;
    option.selected = drama.id === selectedId;
    select.append(option);
  }
  select.disabled = state.dramas.length === 0;
}

function openEpisodeEditor(episode = null) {
  episodeForm.reset();
  episodeForm.dataset.recordId = episode?.id ?? "";
  el("episode-dialog-title").textContent = episode ? "Edit episode" : "New episode";
  fillDramaOptions(episode?.drama_id ?? "");
  episodeForm.elements.season_number.value = episode?.season_number ?? "1";
  episodeForm.elements.episode_number.value = episode?.episode_number ?? "";
  episodeForm.elements.title.value = episode?.title ?? "";
  episodeForm.elements.description.value = episode?.description ?? "";
  episodeForm.elements.cloudinary_public_id.value = episode?.cloudinary_public_id ?? "";
  episodeForm.elements.publication_status.value = episode?.publication_status ?? "draft";
  setFormMessage(episodeForm);
  episodeDialog.showModal();
  if (state.dramas.length) el("episode-drama").focus();
}

function getExisting(view, id) {
  return (view === "dramas" ? state.dramas : state.episodes).find((item) => item.id === id);
}

async function saveDrama(event) {
  event.preventDefault();
  const form = event.currentTarget;
  if (!form.reportValidity()) return;
  const id = form.dataset.recordId;
  const existing = id ? getExisting("dramas", id) : null;
  const values = new FormData(form);
  const status = String(values.get("publication_status"));
  const payload = {
    title: String(values.get("title")).trim(),
    slug: String(values.get("slug")).trim(),
    description: String(values.get("description")).trim(),
    publication_status: status,
    published_at: publishedAtFor(status, existing),
    updated_at: new Date().toISOString(),
  };
  await persistRecord("dramas", id, payload, dramaDialog, form);
}

async function saveEpisode(event) {
  event.preventDefault();
  const form = event.currentTarget;
  if (!form.reportValidity()) return;
  const values = new FormData(form);
  const id = form.dataset.recordId;
  const existing = id ? getExisting("episodes", id) : null;
  const status = String(values.get("publication_status"));
  const publicId = String(values.get("cloudinary_public_id") ?? "").trim();
  if (status === "published" && !publicId) {
    setFormMessage(form, "Add the existing Cloudinary public ID before publishing this episode.");
    return;
  }
  const payload = {
    drama_id: String(values.get("drama_id")),
    season_number: Number(values.get("season_number")),
    episode_number: Number(values.get("episode_number")),
    title: String(values.get("title")).trim(),
    description: String(values.get("description")).trim(),
    publication_status: status,
    cloudinary_public_id: publicId || null,
    published_at: publishedAtFor(status, existing),
    updated_at: new Date().toISOString(),
  };
  await persistRecord("episodes", id, payload, episodeDialog, form);
}

async function persistRecord(table, id, payload, dialog, form) {
  const saveButton = form.querySelector('button[type="submit"]');
  saveButton.disabled = true;
  setFormMessage(form);
  try {
    const query = id
      ? state.supabase.from(table).update(payload).eq("id", id)
      : state.supabase.from(table).insert(payload);
    const { error } = await query;
    if (error) throw error;
    dialog.close();
    setMessage(dashboardMessage, id ? "Changes saved." : "Item added to the catalog.", "success");
    await loadCatalog();
  } catch (error) {
    setFormMessage(form, getFriendlyError(error));
  } finally {
    saveButton.disabled = false;
  }
}

async function changeStatus(item, nextStatus) {
  if (nextStatus === "archived" && !window.confirm(`Archive “${item.title}”? It will no longer appear in the public catalog.`)) return;
  if (nextStatus === "published" && state.view === "episodes" && !item.cloudinary_public_id?.trim()) {
    setMessage(dashboardMessage, "Add an existing Cloudinary public ID before publishing this episode.", "error");
    openEpisodeEditor(item);
    return;
  }
  const table = state.view;
  const payload = {
    publication_status: nextStatus,
    published_at: publishedAtFor(nextStatus, item),
    updated_at: new Date().toISOString(),
  };
  setMessage(dashboardMessage, `Updating ${table === "dramas" ? "drama" : "episode"}…`);
  const { error } = await state.supabase.from(table).update(payload).eq("id", item.id);
  if (error) {
    setMessage(dashboardMessage, getFriendlyError(error, "update"), "error");
    return;
  }
  setMessage(dashboardMessage, nextStatus === "published" ? "Item published." : "Item archived.", "success");
  await loadCatalog();
}

function handleCatalogAction(event) {
  const button = event.target.closest("button[data-action]");
  if (!button) return;
  const item = getExisting(state.view, button.dataset.id);
  if (!item) return;
  if (button.dataset.action === "edit") {
    if (state.view === "dramas") openDramaEditor(item);
    else openEpisodeEditor(item);
    return;
  }
  const nextStatus = button.dataset.action === "archive" ? "archived" : "published";
  void changeStatus(item, nextStatus);
}

function initializeControls() {
  loginForm.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (!loginForm.reportValidity() || !state.supabase) return;
    const submitButton = loginForm.querySelector('button[type="submit"]');
    submitButton.disabled = true;
    setMessage(loginMessage);
    try {
      const values = new FormData(loginForm);
      const { error } = await state.supabase.auth.signInWithPassword({
        email: String(values.get("email")).trim(),
        password: String(values.get("password")),
      });
      if (error) {
        setMessage(loginMessage, loginErrorMessage(error), "error");
        return;
      }
      await verifyAdminAccess();
    } catch {
      setMessage(loginMessage, "Sign-in is temporarily unavailable. Please try again.", "error");
    } finally {
      submitButton.disabled = false;
    }
  });

  el("sign-out").addEventListener("click", async () => {
    const { error } = await state.supabase.auth.signOut({ scope: "local" });
    if (error) setMessage(dashboardMessage, "Could not sign out. Please try again.", "error");
  });

  document.querySelectorAll(".view-tab").forEach((tab) => tab.addEventListener("click", () => updateView(tab.dataset.view)));
  document.querySelectorAll(".filter-button").forEach((button) => button.addEventListener("click", () => {
    state.filter = button.dataset.filter;
    document.querySelectorAll(".filter-button").forEach((filterButton) => filterButton.setAttribute("aria-pressed", String(filterButton === button)));
    renderCatalog();
  }));
  el("catalog-search").addEventListener("input", (event) => {
    state.search = event.currentTarget.value;
    renderCatalog();
  });
  el("new-record").addEventListener("click", () => {
    if (state.view === "dramas") openDramaEditor();
    else openEpisodeEditor();
  });
  contentList.addEventListener("click", handleCatalogAction);
  dramaForm.addEventListener("submit", saveDrama);
  episodeForm.addEventListener("submit", saveEpisode);

  document.querySelectorAll("[data-close-dialog]").forEach((button) => button.addEventListener("click", () => button.closest("dialog").close()));
  [dramaDialog, episodeDialog].forEach((dialog) => dialog.addEventListener("click", (event) => {
    if (event.target === dialog) dialog.close();
  }));
  el("drama-title").addEventListener("input", (event) => {
    const slugInput = el("drama-slug");
    if (slugInput.dataset.touched !== "true") slugInput.value = slugify(event.currentTarget.value);
  });
  el("drama-slug").addEventListener("input", (event) => {
    event.currentTarget.dataset.touched = "true";
  });
}

initializeControls();

loadSupabaseConfig().catch(() => {
  setMessage(loginMessage, "The secure sign-in service is unavailable. Please try again later.", "error");
  const submitButton = loginForm.querySelector('button[type="submit"]');
  submitButton.disabled = true;
});
