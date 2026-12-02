import {
  SHORT_ORIGIN,
  d1QueryUrl,
  generateSlug,
  validateSlug,
  validateTargetUrl,
} from "./lib/utils.js";

const STORAGE_KEYS = ["accountId", "databaseId", "apiToken"];
const MAX_AUTO_RETRIES = 5;
const DELETE_CONFIRM_MS = 3000;

const elements = {
  shortenForm: document.getElementById("shorten-form"),
  targetUrl: document.getElementById("target-url"),
  customSlug: document.getElementById("custom-slug"),
  shortenBtn: document.getElementById("shorten-btn"),
  collisionBanner: document.getElementById("collision-banner"),
  existingTarget: document.getElementById("existing-target"),
  overwriteBtn: document.getElementById("overwrite-btn"),
  cancelOverwriteBtn: document.getElementById("cancel-overwrite-btn"),
  resultBox: document.getElementById("result-box"),
  resultLink: document.getElementById("result-link"),
  manualCopyBtn: document.getElementById("manual-copy-btn"),
  resultNote: document.getElementById("result-note"),
  createStatus: document.getElementById("create-status"),
  manageDetails: document.getElementById("manage-details"),
  manageStatus: document.getElementById("manage-status"),
  refreshLinksBtn: document.getElementById("refresh-links-btn"),
  linksList: document.getElementById("links-list"),
  settingsDetails: document.getElementById("settings-details"),
  accountId: document.getElementById("account-id"),
  databaseId: document.getElementById("database-id"),
  apiToken: document.getElementById("api-token"),
  saveSettingsBtn: document.getElementById("save-settings-btn"),
  testConnectionBtn: document.getElementById("test-connection-btn"),
  settingsStatus: document.getElementById("settings-status"),
};

/** @type {{ slug: string, url: string } | null} */
let pendingOverwrite = null;
let lastShortUrl = "";

function setStatus(el, message, kind = "") {
  el.textContent = message;
  el.classList.remove("status-error", "status-ok");
  if (kind === "error") {
    el.classList.add("status-error");
  } else if (kind === "ok") {
    el.classList.add("status-ok");
  }
}

function clearCollisionBanner() {
  pendingOverwrite = null;
  elements.existingTarget.textContent = "";
  elements.collisionBanner.hidden = true;
}

function showCollisionBanner(slug, url, existingUrl) {
  pendingOverwrite = { slug, url };
  elements.existingTarget.textContent = existingUrl || "(empty value)";
  elements.collisionBanner.hidden = false;
}

function hideResultBox() {
  lastShortUrl = "";
  elements.resultBox.hidden = true;
  elements.resultLink.textContent = "";
  elements.resultLink.removeAttribute("href");
  elements.resultNote.textContent = "";
}

async function copyToClipboard(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

function showResultBox(shortUrl, copied) {
  lastShortUrl = shortUrl;
  elements.resultLink.textContent = shortUrl;
  elements.resultLink.href = shortUrl;
  elements.resultNote.textContent = copied
    ? "Copied to clipboard."
    : "Link created. Use Copy button if clipboard access was blocked.";
  elements.resultBox.hidden = false;
}

async function getStoredCredentials() {
  const stored = await chrome.storage.local.get(STORAGE_KEYS);
  return {
    accountId: typeof stored.accountId === "string" ? stored.accountId.trim() : "",
    databaseId: typeof stored.databaseId === "string" ? stored.databaseId.trim() : "",
    apiToken: typeof stored.apiToken === "string" ? stored.apiToken.trim() : "",
  };
}

function hasCompleteCredentials(creds) {
  return Boolean(creds.accountId && creds.databaseId && creds.apiToken);
}

function readSettingsInputs() {
  return {
    accountId: elements.accountId.value.trim(),
    databaseId: elements.databaseId.value.trim(),
    apiToken: elements.apiToken.value.trim(),
  };
}

async function runD1Query(creds, sql, params = [], fallback = "D1 request failed") {
  const res = await fetch(d1QueryUrl(creds.accountId, creds.databaseId), {
    method: "POST",
    headers: {
      Authorization: `Bearer ${creds.apiToken}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(params.length > 0 ? { sql, params } : { sql }),
  });

  let data = null;
  try {
    data = await res.json();
  } catch {
    throw new Error(`${fallback} (invalid JSON response, HTTP ${res.status})`);
  }

  const statement = Array.isArray(data?.result) ? data.result[0] : null;
  if (!res.ok || data?.success !== true || statement?.success === false) {
    const apiMessages = Array.isArray(data?.errors)
      ? data.errors.map((err) => err?.message).filter(Boolean)
      : [];
    const detail = apiMessages.length > 0
      ? apiMessages.join("; ")
      : statement?.error || `HTTP ${res.status}`;
    throw new Error(`${fallback}: ${detail}`);
  }

  return Array.isArray(statement?.results) ? statement.results : [];
}

async function readExistingSlugValue(creds, slug) {
  const rows = await runD1Query(
    creds,
    "SELECT url FROM links WHERE slug = ?",
    [slug],
    "Collision check failed"
  );
  if (rows.length === 0) {
    return { exists: false, value: "" };
  }
  return { exists: true, value: String(rows[0]?.url ?? "") };
}

async function writeShortLink(creds, slug, targetUrl) {
  await runD1Query(
    creds,
    "INSERT INTO links (slug, url, created_at) VALUES (?, ?, ?) ON CONFLICT(slug) DO UPDATE SET url = excluded.url, created_at = excluded.created_at",
    [slug, targetUrl, Date.now()],
    "Failed to save short link"
  );
}

async function finalizeCreatedLink(slug) {
  const shortUrl = `${SHORT_ORIGIN}/${slug}`;
  const copied = await copyToClipboard(shortUrl);
  showResultBox(shortUrl, copied);
  elements.customSlug.value = "";
  setStatus(elements.createStatus, "");

  if (elements.manageDetails.open) {
    await loadExistingLinks();
  }
}

async function resolveFreeAutoSlug(creds) {
  for (let attempt = 0; attempt < MAX_AUTO_RETRIES; attempt += 1) {
    const candidate = generateSlug(6);
    const check = await readExistingSlugValue(creds, candidate);
    if (!check.exists) {
      return candidate;
    }
  }
  throw new Error("Could not find an unused random slug after 5 attempts. Try again or enter a custom slug.");
}

async function handleShortenSubmit(event) {
  event.preventDefault();
  clearCollisionBanner();
  hideResultBox();
  setStatus(elements.createStatus, "");

  const creds = await getStoredCredentials();
  if (!hasCompleteCredentials(creds)) {
    elements.settingsDetails.open = true;
    setStatus(elements.createStatus, "Configure and save Cloudflare Settings first.", "error");
    return;
  }

  const urlCheck = validateTargetUrl(elements.targetUrl.value);
  if (!urlCheck.valid) {
    setStatus(elements.createStatus, urlCheck.error, "error");
    return;
  }

  const slugCheck = validateSlug(elements.customSlug.value);
  if (!slugCheck.valid) {
    setStatus(elements.createStatus, slugCheck.error, "error");
    return;
  }

  elements.shortenBtn.disabled = true;
  setStatus(elements.createStatus, "Checking slug availability...");

  try {
    let finalSlug = slugCheck.slug;

    if (finalSlug === "") {
      finalSlug = await resolveFreeAutoSlug(creds);
    } else {
      const existing = await readExistingSlugValue(creds, finalSlug);
      if (existing.exists) {
        setStatus(elements.createStatus, "");
        showCollisionBanner(finalSlug, urlCheck.url, existing.value);
        return;
      }
    }

    setStatus(elements.createStatus, "Saving short link...");
    await writeShortLink(creds, finalSlug, urlCheck.url);
    await finalizeCreatedLink(finalSlug);
  } catch (err) {
    setStatus(elements.createStatus, err.message || "Failed to create short link.", "error");
  } finally {
    elements.shortenBtn.disabled = false;
  }
}

async function handleOverwriteConfirm() {
  if (!pendingOverwrite) {
    return;
  }

  const { slug, url } = pendingOverwrite;
  const creds = await getStoredCredentials();
  if (!hasCompleteCredentials(creds)) {
    elements.settingsDetails.open = true;
    setStatus(elements.createStatus, "Configure and save Cloudflare Settings first.", "error");
    return;
  }

  elements.overwriteBtn.disabled = true;
  elements.cancelOverwriteBtn.disabled = true;
  setStatus(elements.createStatus, "Overwriting existing link...");

  try {
    await writeShortLink(creds, slug, url);
    clearCollisionBanner();
    await finalizeCreatedLink(slug);
  } catch (err) {
    setStatus(elements.createStatus, err.message || "Failed to overwrite link.", "error");
  } finally {
    elements.overwriteBtn.disabled = false;
    elements.cancelOverwriteBtn.disabled = false;
  }
}

function buildLinkRow(row, creds) {
  const name = String(row.slug);
  const targetUrl = typeof row.url === "string" ? row.url : "";

  const item = document.createElement("li");
  item.className = "link-item";

  const label = document.createElement("span");
  label.className = "link-slug mono";
  label.textContent = name;
  label.title = targetUrl ? `${SHORT_ORIGIN}/${name} → ${targetUrl}` : `${SHORT_ORIGIN}/${name}`;

  const actions = document.createElement("div");
  actions.className = "link-actions";

  const copyBtn = document.createElement("button");
  copyBtn.type = "button";
  copyBtn.className = "btn btn-secondary btn-sm";
  copyBtn.textContent = "Copy";
  copyBtn.addEventListener("click", async () => {
    const ok = await copyToClipboard(`${SHORT_ORIGIN}/${name}`);
    setStatus(
      elements.manageStatus,
      ok ? `Copied ${SHORT_ORIGIN}/${name}` : "Clipboard write blocked.",
      ok ? "ok" : "error"
    );
  });

  const openBtn = document.createElement("button");
  openBtn.type = "button";
  openBtn.className = "btn btn-secondary btn-sm";
  openBtn.textContent = "Open";
  openBtn.addEventListener("click", async () => {
    await chrome.tabs.create({ url: `${SHORT_ORIGIN}/${name}` });
  });

  const deleteBtn = document.createElement("button");
  deleteBtn.type = "button";
  deleteBtn.className = "btn btn-secondary btn-sm";
  deleteBtn.textContent = "Delete";

  let confirmTimer = null;
  let armed = false;

  const disarmDelete = () => {
    armed = false;
    deleteBtn.textContent = "Delete";
    deleteBtn.classList.remove("btn-danger");
    deleteBtn.classList.add("btn-secondary");
    if (confirmTimer !== null) {
      clearTimeout(confirmTimer);
      confirmTimer = null;
    }
  };

  deleteBtn.addEventListener("click", async () => {
    if (!armed) {
      armed = true;
      deleteBtn.textContent = "Confirm?";
      deleteBtn.classList.remove("btn-secondary");
      deleteBtn.classList.add("btn-danger");
      confirmTimer = setTimeout(disarmDelete, DELETE_CONFIRM_MS);
      return;
    }

    disarmDelete();
    deleteBtn.disabled = true;

    try {
      await runD1Query(
        creds,
        "DELETE FROM links WHERE slug = ?",
        [name],
        "Delete failed"
      );
      item.remove();
      setStatus(elements.manageStatus, `Deleted /${name}`, "ok");
    } catch (err) {
      deleteBtn.disabled = false;
      setStatus(elements.manageStatus, err.message || "Delete failed.", "error");
    }
  });

  actions.append(copyBtn, openBtn, deleteBtn);
  item.append(label, actions);
  return item;
}

async function loadExistingLinks() {
  const creds = await getStoredCredentials();
  if (!hasCompleteCredentials(creds)) {
    elements.linksList.replaceChildren();
    setStatus(elements.manageStatus, "Configure Cloudflare Settings first.", "error");
    return;
  }

  elements.refreshLinksBtn.disabled = true;
  setStatus(elements.manageStatus, "Loading links...");

  try {
    const results = await runD1Query(
      creds,
      "SELECT slug, url, created_at FROM links ORDER BY created_at DESC LIMIT 50",
      [],
      "Failed to list links"
    );

    const rows = results
      .filter((entry) => typeof entry?.slug === "string" && entry.slug.length > 0)
      .map((entry) => buildLinkRow(entry, creds));

    if (rows.length === 0) {
      elements.linksList.replaceChildren();
      setStatus(elements.manageStatus, "No short links found.");
      return;
    }

    elements.linksList.replaceChildren(...rows);
    setStatus(elements.manageStatus, `Showing ${rows.length} link${rows.length === 1 ? "" : "s"}.`);
  } catch (err) {
    setStatus(elements.manageStatus, err.message || "Failed to load links.", "error");
  } finally {
    elements.refreshLinksBtn.disabled = false;
  }
}

async function handleSaveSettings() {
  const creds = readSettingsInputs();
  await chrome.storage.local.set(creds);
  elements.accountId.value = creds.accountId;
  elements.databaseId.value = creds.databaseId;
  elements.apiToken.value = creds.apiToken;

  if (!hasCompleteCredentials(creds)) {
    setStatus(elements.settingsStatus, "Saved, but all three fields are required.", "error");
    return;
  }

  setStatus(elements.settingsStatus, "Settings saved locally.", "ok");
}

async function handleTestConnection() {
  const creds = readSettingsInputs();
  if (!hasCompleteCredentials(creds)) {
    setStatus(elements.settingsStatus, "Enter Account ID, D1 Database ID, and API Token.", "error");
    return;
  }

  elements.testConnectionBtn.disabled = true;
  setStatus(elements.settingsStatus, "Testing connection...");

  try {
    await runD1Query(creds, "SELECT 1 AS ok FROM links LIMIT 1", [], "Connection failed");
    setStatus(elements.settingsStatus, "Connection OK", "ok");
  } catch (err) {
    setStatus(elements.settingsStatus, err.message || "Connection failed.", "error");
  } finally {
    elements.testConnectionBtn.disabled = false;
  }
}

async function populateActiveTabUrl() {
  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (!tab?.url) {
      return;
    }
    const parsed = new URL(tab.url);
    if (parsed.protocol === "http:" || parsed.protocol === "https:") {
      elements.targetUrl.value = tab.url;
    }
  } catch {
    // Ignore restricted/non-URL tabs without blocking popup initialization.
  }
}

async function init() {
  const creds = await getStoredCredentials();
  elements.accountId.value = creds.accountId;
  elements.databaseId.value = creds.databaseId;
  elements.apiToken.value = creds.apiToken;

  if (!hasCompleteCredentials(creds)) {
    elements.settingsDetails.open = true;
  }

  await populateActiveTabUrl();

  elements.shortenForm.addEventListener("submit", handleShortenSubmit);
  elements.targetUrl.addEventListener("input", clearCollisionBanner);
  elements.customSlug.addEventListener("input", clearCollisionBanner);
  elements.overwriteBtn.addEventListener("click", handleOverwriteConfirm);
  elements.cancelOverwriteBtn.addEventListener("click", clearCollisionBanner);
  elements.manualCopyBtn.addEventListener("click", async () => {
    if (!lastShortUrl) return;
    const copied = await copyToClipboard(lastShortUrl);
    elements.resultNote.textContent = copied
      ? "Copied to clipboard."
      : "Clipboard write blocked.";
  });

  elements.manageDetails.addEventListener("toggle", async () => {
    if (elements.manageDetails.open) {
      await loadExistingLinks();
    }
  });
  elements.refreshLinksBtn.addEventListener("click", loadExistingLinks);

  elements.saveSettingsBtn.addEventListener("click", handleSaveSettings);
  elements.testConnectionBtn.addEventListener("click", handleTestConnection);
}

document.addEventListener("DOMContentLoaded", init);
