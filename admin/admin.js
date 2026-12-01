import { createClient } from "https://esm.sh/@supabase/supabase-js@2.95.0";

const DRAMA_FIELDS = "id,title,slug,description,publication_status,published_at,created_at,updated_at";
const EPISODE_FIELDS = "id,drama_id,season_number,episode_number,title,description,publication_status,cloudinary_public_id,video_storage_path,thumbnail_storage_path,published_at,created_at,updated_at";
const VIDEO_BUCKET = "drama-videos";
const THUMBNAIL_BUCKET = "drama-thumbnails";
const VIDEO_MIME_TYPES = new Set(["video/mp4", "video/webm", "video/quicktime", "video/x-m4v"]);
const THUMBNAIL_EXTENSIONS = { "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp", "image/avif": "avif" };
const MAX_VIDEO_BYTES = 500 * 1024 * 1024;
const MAX_THUMBNAIL_BYTES = 5 * 1024 * 1024;
const state = {
  supabase: null,
  config: null,
  user: null,
  dramas: [],
  episodes: [],
  videos: [],
  videoLoadError: false,
  view: "dramas",
  filter: "all",
  search: "",
  thumbnailFile: null,
  thumbnailPath: null,
  thumbnailObjectUrl: null,
  thumbnailRequestId: 0,
  removeThumbnail: false,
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
const videoPreviewDialog = el("video-preview-dialog");
const videoPreviewPlayer = el("video-preview-player");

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
  if (error?.code === "23514") return "Published episodes need a private Supabase video or an existing Cloudinary public ID.";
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
  state.videos = [];
  state.videoLoadError = false;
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

  state.config = { url: config.url, key: config.key };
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
  await loadVideos();
  renderStats();
  renderCatalog();
  setMessage(dashboardMessage, state.videoLoadError && state.view === "videos" ? "The private video library could not be loaded. Please try again." : "", state.videoLoadError && state.view === "videos" ? "error" : "");
}

async function loadVideos() {
  try {
    const { data, error } = await state.supabase.storage.from(VIDEO_BUCKET).list("", {
      limit: 1000,
      sortBy: { column: "created_at", order: "desc" },
    });
    if (error) throw error;
    state.videos = (data ?? [])
      .filter((file) => file.id && file.name)
      .map((file) => ({ ...file, path: file.name }));
    state.videoLoadError = false;
    return true;
  } catch {
    state.videos = [];
    state.videoLoadError = true;
    return false;
  }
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
  const items = state.view === "dramas" ? state.dramas : state.view === "episodes" ? state.episodes : state.videos;
  const query = state.search.trim().toLowerCase();
  return items.filter((item) => {
    if (state.view !== "videos" && state.filter !== "all" && item.publication_status !== state.filter) return false;
    const searchable = state.view === "videos"
      ? [item.name, item.path, item.metadata?.mimetype]
      : [item.title, item.description, item.publication_status];
    if (state.view === "dramas") searchable.push(item.slug);
    if (state.view === "episodes") searchable.push(getDramaTitle(item.drama_id), `season ${item.season_number}`, `episode ${item.episode_number}`);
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
  button.dataset.id = item.path ?? item.id;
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
  actions.append(makeActionButton("Delete", "delete", item, "delete-action"));
  article.append(actions);
  return article;
}

function createVideoCard(video) {
  const article = makeElement("article", "content-card");
  const top = makeElement("div", "content-card-top");
  const title = makeElement("h3", "", video.name);
  const size = Number(video.metadata?.size ?? 0);
  const uploadedAt = video.created_at || video.updated_at || new Date().toISOString();
  const detail = makeElement("p", "content-meta", `${formatFileSize(size)} · ${new Date(uploadedAt).toLocaleDateString()}`);
  const titleWrap = makeElement("div");
  titleWrap.append(title, detail);
  top.append(titleWrap, makeStatusPill("private"));
  article.append(top);
  const path = makeElement("code", "", video.path);
  article.append(path);
  const linkedEpisodes = state.episodes.filter((episode) => episode.video_storage_path === video.path);
  const status = makeElement("p", "content-description", linkedEpisodes.length ? `Linked to ${linkedEpisodes.length} episode${linkedEpisodes.length === 1 ? "" : "s"}.` : "Not linked to an episode yet.");
  article.append(status);
  const actions = makeElement("div", "content-actions");
  const previewButton = makeActionButton("Preview", "preview-video", video);
  previewButton.setAttribute("aria-label", `Preview ${video.name}`);
  const deleteButton = makeActionButton("Delete file", "delete-video", video, "delete-action");
  deleteButton.disabled = linkedEpisodes.length > 0;
  deleteButton.setAttribute("aria-label", linkedEpisodes.length ? `${video.name} is in use` : `Delete ${video.name}`);
  actions.append(previewButton, deleteButton);
  article.append(actions);
  return article;
}

function renderCatalog() {
  const items = getVisibleItems();
  contentList.replaceChildren();
  contentList.setAttribute("aria-labelledby", `${state.view}-tab`);

  if (!items.length) {
    const empty = makeElement("div", "empty-state");
    const filtered = state.search || (state.view !== "videos" && state.filter !== "all");
    const title = makeElement("strong", "", filtered ? "No matching items" : `No ${state.view} yet`);
    const copy = state.view === "videos"
      ? "Upload a private video, then attach it to an episode."
      : filtered ? "Try another search or status filter." : `Add your first ${state.view === "dramas" ? "drama" : "episode"} to get started.`;
    empty.append(title, makeElement("span", "", copy));
    contentList.append(empty);
    return;
  }

  for (const item of items) contentList.append(state.view === "videos" ? createVideoCard(item) : createCatalogCard(item));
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
  document.querySelector(".filter-row").hidden = view === "videos";
  el("catalog-heading").textContent = view === "dramas" ? "Dramas" : view === "episodes" ? "Episodes" : "Video library";
  el("new-record").innerHTML = view === "videos" ? '<span aria-hidden="true">↑</span> Upload video' : `<span aria-hidden="true">+</span> New ${view === "dramas" ? "drama" : "episode"}`;
  el("catalog-search").placeholder = view === "dramas" ? "Search dramas" : view === "episodes" ? "Search episodes" : "Search videos";
  el("catalog-search").setAttribute("aria-label", view === "dramas" ? "Search dramas" : view === "episodes" ? "Search episodes" : "Search videos");
  setMessage(dashboardMessage, view === "videos" && state.videoLoadError ? "The private video library could not be loaded. Please try again." : "", view === "videos" && state.videoLoadError ? "error" : "");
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

function fillVideoOptions(selectedPath = "") {
  const select = el("episode-video");
  select.replaceChildren();
  const placeholder = document.createElement("option");
  placeholder.value = "";
  placeholder.textContent = state.videos.length ? "No video attached" : "Upload a video first";
  placeholder.selected = !selectedPath;
  select.append(placeholder);

  const videos = [...state.videos];
  if (selectedPath && !videos.some((video) => video.path === selectedPath)) {
    videos.unshift({ name: selectedPath.split("/").pop(), path: selectedPath });
  }
  for (const video of videos) {
    const option = document.createElement("option");
    option.value = video.path;
    option.textContent = video.name;
    option.selected = video.path === selectedPath;
    select.append(option);
  }
}

function resetEpisodeThumbnailState() {
  state.thumbnailRequestId += 1;
  if (state.thumbnailObjectUrl) URL.revokeObjectURL(state.thumbnailObjectUrl);
  state.thumbnailFile = null;
  state.thumbnailPath = null;
  state.thumbnailObjectUrl = null;
  state.removeThumbnail = false;
  const input = el("episode-thumbnail-input");
  const preview = el("episode-thumbnail-preview");
  if (input) input.value = "";
  if (preview) {
    preview.removeAttribute("src");
    preview.closest(".thumbnail-preview-wrap").hidden = true;
  }
  const removeButton = el("remove-episode-thumbnail");
  if (removeButton) removeButton.hidden = true;
}

function showThumbnailPreview(source) {
  const preview = el("episode-thumbnail-preview");
  preview.src = source;
  preview.closest(".thumbnail-preview-wrap").hidden = false;
}

async function loadThumbnailPreview(path, requestId) {
  try {
    const { data, error } = await state.supabase.storage.from(THUMBNAIL_BUCKET).createSignedUrl(path, 30 * 60);
    if (requestId !== state.thumbnailRequestId) return;
    if (error || !data?.signedUrl) throw error ?? new Error("Preview unavailable");
    showThumbnailPreview(data.signedUrl);
  } catch {
    if (requestId === state.thumbnailRequestId) {
      setFormMessage(episodeForm, "The saved thumbnail preview is unavailable. It will stay attached unless you replace or remove it.");
    }
  }
}

function handleThumbnailSelection(event) {
  const file = event.currentTarget.files?.[0];
  if (!file) return;
  if (!Object.hasOwn(THUMBNAIL_EXTENSIONS, file.type)) {
    setFormMessage(episodeForm, "Choose a JPEG, PNG, WebP, or AVIF image.");
    event.currentTarget.value = "";
    return;
  }
  if (file.size > MAX_THUMBNAIL_BYTES) {
    setFormMessage(episodeForm, "Thumbnail images must be 5 MB or smaller.");
    event.currentTarget.value = "";
    return;
  }
  if (state.thumbnailObjectUrl) URL.revokeObjectURL(state.thumbnailObjectUrl);
  state.thumbnailFile = file;
  state.removeThumbnail = false;
  state.thumbnailObjectUrl = URL.createObjectURL(file);
  showThumbnailPreview(state.thumbnailObjectUrl);
  el("remove-episode-thumbnail").hidden = false;
  setFormMessage(episodeForm);
}

function removeEpisodeThumbnailSelection() {
  if (state.thumbnailObjectUrl) URL.revokeObjectURL(state.thumbnailObjectUrl);
  state.thumbnailObjectUrl = null;
  state.thumbnailFile = null;
  state.removeThumbnail = true;
  el("episode-thumbnail-input").value = "";
  const preview = el("episode-thumbnail-preview");
  preview.removeAttribute("src");
  preview.closest(".thumbnail-preview-wrap").hidden = true;
  el("remove-episode-thumbnail").hidden = true;
  setFormMessage(episodeForm);
}

function openEpisodeEditor(episode = null) {
  resetEpisodeThumbnailState();
  episodeForm.reset();
  episodeForm.dataset.recordId = episode?.id ?? "";
  el("episode-dialog-title").textContent = episode ? "Edit episode" : "New episode";
  fillDramaOptions(episode?.drama_id ?? "");
  fillVideoOptions(episode?.video_storage_path ?? "");
  episodeForm.elements.season_number.value = episode?.season_number ?? "1";
  episodeForm.elements.episode_number.value = episode?.episode_number ?? "";
  episodeForm.elements.title.value = episode?.title ?? "";
  episodeForm.elements.description.value = episode?.description ?? "";
  episodeForm.elements.cloudinary_public_id.value = episode?.cloudinary_public_id ?? "";
  episodeForm.elements.publication_status.value = episode?.publication_status ?? "draft";
  state.thumbnailPath = episode?.thumbnail_storage_path ?? null;
  el("remove-episode-thumbnail").hidden = !state.thumbnailPath;
  setFormMessage(episodeForm);
  episodeDialog.showModal();
  if (state.thumbnailPath) void loadThumbnailPreview(state.thumbnailPath, state.thumbnailRequestId);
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
  const videoPath = String(values.get("video_storage_path") ?? "").trim();
  if (status === "published" && !publicId && !videoPath) {
    setFormMessage(form, "Choose a private Supabase video or provide the legacy Cloudinary public ID before publishing.");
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
    video_storage_path: videoPath || null,
    thumbnail_storage_path: existing?.thumbnail_storage_path ?? null,
    published_at: publishedAtFor(status, existing),
    updated_at: new Date().toISOString(),
  };

  const saveButton = form.querySelector('button[type="submit"]');
  saveButton.disabled = true;
  setFormMessage(form);
  let uploadedThumbnailPath = null;
  try {
    if (state.thumbnailFile) {
      uploadedThumbnailPath = await uploadEpisodeThumbnail(state.thumbnailFile);
      payload.thumbnail_storage_path = uploadedThumbnailPath;
    } else if (state.removeThumbnail) {
      payload.thumbnail_storage_path = null;
    }

    const saved = await persistRecord("episodes", id, payload, episodeDialog, form);
    if (!saved && uploadedThumbnailPath) {
      const cleanupError = await removeThumbnailObjects([uploadedThumbnailPath]);
      if (cleanupError) setFormMessage(form, "Episode save failed and its temporary image could not be removed. The image remains private; please retry or contact the project owner.");
    }
    if (saved && existing?.thumbnail_storage_path && existing.thumbnail_storage_path !== payload.thumbnail_storage_path) {
      const cleanupError = await removeThumbnailObjects([existing.thumbnail_storage_path]);
      if (cleanupError) setMessage(dashboardMessage, "Episode saved, but the previous private thumbnail could not be deleted.", "error");
    }
  } catch {
    if (uploadedThumbnailPath) await removeThumbnailObjects([uploadedThumbnailPath]);
    setFormMessage(form, "Thumbnail upload failed. Choose an allowed image up to 5 MB and try again.");
  } finally {
    saveButton.disabled = false;
  }
}

async function persistRecord(table, id, payload, dialog, form) {
  const saveButton = form.querySelector('button[type="submit"]');
  const wasDisabled = saveButton.disabled;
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
    return true;
  } catch (error) {
    setFormMessage(form, getFriendlyError(error));
    return false;
  } finally {
    saveButton.disabled = wasDisabled;
  }
}

async function changeStatus(item, nextStatus) {
  if (nextStatus === "archived" && !window.confirm(`Archive “${item.title}”? It will no longer appear in the public catalog.`)) return;
  if (nextStatus === "published" && state.view === "episodes" && !item.cloudinary_public_id?.trim() && !item.video_storage_path?.trim()) {
    setMessage(dashboardMessage, "Choose a private Supabase video or add a Cloudinary public ID before publishing this episode.", "error");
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
  if (!button || button.disabled) return;
  if (state.view === "videos") {
    const video = state.videos.find((item) => item.path === button.dataset.id);
    if (!video) return;
    if (button.dataset.action === "preview-video") void previewVideo(video);
    if (button.dataset.action === "delete-video") void deleteVideo(video);
    return;
  }
  const item = getExisting(state.view, button.dataset.id);
  if (!item) return;
  if (button.dataset.action === "edit") {
    if (state.view === "dramas") openDramaEditor(item);
    else openEpisodeEditor(item);
    return;
  }
  if (button.dataset.action === "delete") {
    void deleteCatalogItem(item);
    return;
  }
  const nextStatus = button.dataset.action === "archive" ? "archived" : "published";
  void changeStatus(item, nextStatus);
}

function formatFileSize(bytes) {
  if (!Number.isFinite(bytes) || bytes < 0) return "Size unavailable";
  if (bytes < 1024) return `${bytes} B`;
  const units = ["KB", "MB", "GB"];
  let size = bytes / 1024;
  let unitIndex = 0;
  while (size >= 1024 && unitIndex < units.length - 1) {
    size /= 1024;
    unitIndex += 1;
  }
  return `${size.toFixed(size >= 10 ? 0 : 1)} ${units[unitIndex]}`;
}

async function previewVideo(video) {
  const { data, error } = await state.supabase.storage.from(VIDEO_BUCKET).createSignedUrl(video.path, 30 * 60);
  if (error || !data?.signedUrl) {
    setMessage(dashboardMessage, "This private video could not be opened. Please try again.", "error");
    return;
  }
  el("video-preview-title").textContent = video.name;
  videoPreviewPlayer.src = data.signedUrl;
  videoPreviewDialog.showModal();
}

async function removeStorageObjects(bucket, paths) {
  const uniquePaths = [...new Set(paths.filter(Boolean))];
  if (!uniquePaths.length) return null;
  const { error } = await state.supabase.storage.from(bucket).remove(uniquePaths);
  return error ?? null;
}

async function removeVideoObjects(paths) {
  return removeStorageObjects(VIDEO_BUCKET, paths);
}

async function removeThumbnailObjects(paths) {
  return removeStorageObjects(THUMBNAIL_BUCKET, paths);
}

async function uploadEpisodeThumbnail(file) {
  const extension = THUMBNAIL_EXTENSIONS[file.type];
  if (!extension || file.size > MAX_THUMBNAIL_BYTES) throw new Error("Invalid thumbnail");
  const path = `episodes/${crypto.randomUUID()}.${extension}`;
  const { error } = await state.supabase.storage.from(THUMBNAIL_BUCKET).upload(path, file, {
    cacheControl: "3600",
    contentType: file.type,
    upsert: false,
  });
  if (error) throw error;
  return path;
}

async function deleteVideo(video) {
  const { data: linkedEpisodes, error: lookupError } = await state.supabase
    .from("episodes")
    .select("id")
    .eq("video_storage_path", video.path)
    .limit(1);
  if (lookupError) {
    setMessage(dashboardMessage, "Could not check whether this video is in use. Please try again.", "error");
    return;
  }
  if (linkedEpisodes?.length) {
    setMessage(dashboardMessage, "Detach this video from its episode before deleting the file.", "error");
    return;
  }
  if (!window.confirm(`Permanently delete “${video.name}” from the private video library?`)) return;
  const error = await removeVideoObjects([video.path]);
  if (error) {
    setMessage(dashboardMessage, "The video could not be deleted. Check your administrator access and try again.", "error");
    return;
  }
  await loadVideos();
  renderCatalog();
  setMessage(dashboardMessage, "Private video deleted.", "success");
}

async function deleteCatalogItem(item) {
  const table = state.view;
  let episodeRows = [];
  if (table === "dramas") {
    const { data, error } = await state.supabase.from("episodes").select("id,video_storage_path,thumbnail_storage_path").eq("drama_id", item.id);
    if (error) {
      setMessage(dashboardMessage, "Could not load the drama’s episodes for deletion. Please try again.", "error");
      return;
    }
    episodeRows = data ?? [];
  }

  const description = table === "dramas"
    ? `Delete “${item.title}” and its ${episodeRows.length} episode${episodeRows.length === 1 ? "" : "s"}? This permanently removes the series, episodes, and linked private video and thumbnail files.`
    : `Delete “${item.title}” permanently${item.video_storage_path || item.thumbnail_storage_path ? " and remove its linked private video and thumbnail files" : ""}?`;
  if (!window.confirm(description)) return;

  if (episodeRows.length) {
    const { data, error } = await state.supabase.from("episodes").delete().in("id", episodeRows.map((episode) => episode.id)).select("id");
    if (error || data?.length !== episodeRows.length) {
      setMessage(dashboardMessage, "The episodes could not all be deleted. The series was left in place.", "error");
      await loadCatalog();
      return;
    }
  }

  const { data: deletedRows, error } = await state.supabase.from(table).delete().eq("id", item.id).select("id");
  if (error || !deletedRows?.length) {
    setMessage(dashboardMessage, table === "dramas" && episodeRows.length
      ? "The episodes were removed, but the series could not be deleted. Refresh and try again."
      : "This item could not be deleted. Check your administrator access and try again.", "error");
    await loadCatalog();
    return;
  }

  const videoPaths = table === "dramas"
    ? episodeRows.map((episode) => episode.video_storage_path)
    : [item.video_storage_path];
  const thumbnailPaths = table === "dramas"
    ? episodeRows.map((episode) => episode.thumbnail_storage_path)
    : [item.thumbnail_storage_path];
  const [videoStorageError, thumbnailStorageError] = await Promise.all([
    removeVideoObjects(videoPaths),
    removeThumbnailObjects(thumbnailPaths),
  ]);
  const storageError = videoStorageError || thumbnailStorageError;
  await loadCatalog();
  setMessage(dashboardMessage, storageError
    ? "Catalog item deleted, but one or more private assets could not be removed. Check storage access and try again."
    : table === "dramas" ? "Drama and episodes deleted." : "Catalog item deleted.", storageError ? "error" : "success");
}

function getResumableUploadEndpoint() {
  const projectUrl = new URL(state.config.url);
  const hostname = projectUrl.hostname.endsWith(".supabase.co")
    ? projectUrl.hostname.replace(/\.supabase\.co$/, ".storage.supabase.co")
    : projectUrl.host;
  return `${projectUrl.protocol}//${hostname}/storage/v1/upload/resumable`;
}

async function uploadVideo(file) {
  if (!file) return;
  const input = el("video-upload-input");
  const progress = el("upload-progress");
  const message = el("upload-message");
  setMessage(message);
  if (!VIDEO_MIME_TYPES.has(file.type)) {
    setMessage(message, "Choose an MP4, WebM, MOV, or M4V video file.", "error");
    input.value = "";
    return;
  }
  if (file.size > MAX_VIDEO_BYTES) {
    setMessage(message, "This file exceeds the 500 MB limit for the private video library.", "error");
    input.value = "";
    return;
  }

  const { data: sessionData, error: sessionError } = await state.supabase.auth.getSession();
  if (sessionError || !sessionData.session?.access_token) {
    setMessage(message, "Your administrator session expired. Sign in again before uploading.", "error");
    input.value = "";
    return;
  }

  const safeName = file.name.replace(/[^A-Za-z0-9._-]+/g, "-").replace(/^-+|-+$/g, "").slice(-100) || "video";
  const objectName = `${crypto.randomUUID()}-${safeName}`;
  progress.hidden = false;
  progress.value = 0;
  const uploadButton = el("new-record");
  uploadButton.disabled = true;
  setMessage(message, "Starting private upload…");

  try {
    const { Upload } = await import("https://esm.sh/tus-js-client@4.3.1");
    await new Promise((resolve, reject) => {
      const upload = new Upload(file, {
        endpoint: getResumableUploadEndpoint(),
        headers: {
          apikey: state.config.key,
          authorization: `Bearer ${sessionData.session.access_token}`,
        },
        chunkSize: 6 * 1024 * 1024,
        uploadDataDuringCreation: true,
        removeFingerprintOnSuccess: true,
        retryDelays: [0, 1000, 3000, 5000, 10000],
        metadata: {
          bucketName: VIDEO_BUCKET,
          objectName,
          contentType: file.type,
          cacheControl: "3600",
        },
        onError: reject,
        onProgress: (uploaded, total) => {
          const percent = total ? Math.floor((uploaded / total) * 100) : 0;
          progress.value = percent;
          setMessage(message, `Uploading private video… ${percent}%`);
        },
        onSuccess: resolve,
      });
      void upload.findPreviousUploads().then((previousUploads) => {
        if (previousUploads.length) upload.resumeFromPreviousUpload(previousUploads[0]);
        upload.start();
      }).catch(reject);
    });
    const videosLoaded = await loadVideos();
    renderCatalog();
    setMessage(message, videosLoaded
      ? "Video uploaded to private storage. Attach it to an episode from the episode editor."
      : "Video uploaded, but the library could not refresh. Switch tabs and try again.", videosLoaded ? "success" : "error");
  } catch {
    setMessage(message, "Upload failed. Check the file format, size, and administrator access, then try again.", "error");
  } finally {
    progress.hidden = true;
    uploadButton.disabled = false;
    input.value = "";
  }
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
    if (state.view === "videos") {
      el("video-upload-input").click();
      return;
    }
    if (state.view === "dramas") openDramaEditor();
    else openEpisodeEditor();
  });
  el("video-upload-input").addEventListener("change", (event) => uploadVideo(event.currentTarget.files?.[0]));
  el("episode-thumbnail-input").addEventListener("change", handleThumbnailSelection);
  el("remove-episode-thumbnail").addEventListener("click", removeEpisodeThumbnailSelection);
  contentList.addEventListener("click", handleCatalogAction);
  dramaForm.addEventListener("submit", saveDrama);
  episodeForm.addEventListener("submit", saveEpisode);

  document.querySelectorAll("[data-close-dialog]").forEach((button) => button.addEventListener("click", () => button.closest("dialog").close()));
  episodeDialog.addEventListener("close", resetEpisodeThumbnailState);
  [dramaDialog, episodeDialog, videoPreviewDialog].forEach((dialog) => dialog.addEventListener("click", (event) => {
    if (event.target === dialog) dialog.close();
  }));
  videoPreviewDialog.addEventListener("close", () => {
    videoPreviewPlayer.pause();
    videoPreviewPlayer.removeAttribute("src");
    videoPreviewPlayer.load();
  });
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
