import {
  SHORT_ORIGIN,
  generateSlug,
  kvBaseUrl,
  validateSlug,
  validateTargetUrl,
} from "./lib/utils.js";

const STORAGE_KEYS = ["accountId", "namespaceId", "apiToken"];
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
  namespaceId: document.getElementById("namespace-id"),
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
    namespaceId: typeof stored.namespaceId === "string" ? stored.namespaceId.trim() : "",
    apiToken: typeof stored.apiToken === "string" ? stored.apiToken.trim() : "",
  };
}

function hasCompleteCredentials(creds) {
  return Boolean(creds.accountId && creds.namespaceId && creds.apiToken);
}

function readSettingsInputs() {
  return {
    accountId: elements.accountId.value.trim(),
    namespaceId: elements.namespaceId.value.trim(),
    apiToken: elements.apiToken.value.trim(),
  };
}

async function extractCloudflareError(res, fallback) {
  try {
    const data = await res.json();
    if (Array.isArray(data?.errors) && data.errors.length > 0) {
      const messages = data.errors
        .map((err) => (err?.message ? String(err.message) : ""))
        .filter(Boolean);
      if (messages.length > 0) {
        return messages.join("; ");
      }
    }
  } catch {
    // Fall back to HTTP status message if response body is not JSON.
  }
  return `${fallback} (HTTP ${res.status})`;
}

async function parseSuccessJson(res, fallback) {
  let data = null;
  try {
    data = await res.json();
  } catch {
    throw new Error(`${fallback} (invalid JSON response, HTTP ${res.status})`);
  }

  if (!res.ok || !data?.success) {
    const apiMessages = Array.isArray(data?.errors)
      ? data.errors.map((err) => err?.message).filter(Boolean)
      : [];
    const detail = apiMessages.length > 0 ? apiMessages.join("; ") : `HTTP ${res.status}`;
    throw new Error(`${fallback}: ${detail}`);
  }

  return data;
}

async function readExistingSlugValue(creds, slug) {
  const url = `${kvBaseUrl(creds.accountId, creds.namespaceId)}/values/${encodeURIComponent(slug)}`;
  const res = await fetch(url, {
    method: "GET",
    headers: {
      Authorization: `Bearer ${creds.apiToken}`,
    },
  });

  if (res.status === 404) {
    return { exists: false, value: "" };
  }
  if (res.status === 200) {
    return { exists: true, value: await res.text() };
  }

  throw new Error(await extractCloudflareError(res, "Collision check failed"));
}

async function writeShortLink(creds, slug, targetUrl) {
  const url = `${kvBaseUrl(creds.accountId, creds.namespaceId)}/values/${encodeURIComponent(slug)}`;
  const res = await fetch(url, {
    method: "PUT",
    headers: {
      Authorization: `Bearer ${creds.apiToken}`,
      "Content-Type": "text/plain; charset=utf-8",
    },
    body: targetUrl,
  });

  await parseSuccessJson(res, "Failed to save short link");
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

function buildLinkRow(name, creds) {
  const item = document.createElement("li");
  item.className = "link-item";

  const label = document.createElement("span");
  label.className = "link-slug mono";
  label.textContent = `s.egodevnull.com/${name}`;
  label.title = `${SHORT_ORIGIN}/${name}`;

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
      const delUrl = `${kvBaseUrl(creds.accountId, creds.namespaceId)}/values/${encodeURIComponent(name)}`;
      const res = await fetch(delUrl, {
        method: "DELETE",
        headers: {
          Authorization: `Bearer ${creds.apiToken}`,
        },
      });
      await parseSuccessJson(res, "Delete failed");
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
    const listUrl = `${kvBaseUrl(creds.accountId, creds.namespaceId)}/keys?limit=50`;
    const res = await fetch(listUrl, {
      method: "GET",
      headers: {
        Authorization: `Bearer ${creds.apiToken}`,
      },
    });
    const data = await parseSuccessJson(res, "Failed to list links");
    const keys = Array.isArray(data.result) ? data.result : [];

    if (keys.length === 0) {
      elements.linksList.replaceChildren();
      setStatus(elements.manageStatus, "No short links found.");
      return;
    }

    const rows = keys
      .map((entry) => (typeof entry?.name === "string" ? entry.name : ""))
      .filter(Boolean)
      .map((name) => buildLinkRow(name, creds));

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
  elements.namespaceId.value = creds.namespaceId;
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
    setStatus(elements.settingsStatus, "Enter Account ID, KV Namespace ID, and API Token.", "error");
    return;
  }

  elements.testConnectionBtn.disabled = true;
  setStatus(elements.settingsStatus, "Testing connection...");

  try {
    const testUrl = `${kvBaseUrl(creds.accountId, creds.namespaceId)}/keys?limit=1`;
    const res = await fetch(testUrl, {
      method: "GET",
      headers: {
        Authorization: `Bearer ${creds.apiToken}`,
      },
    });
    await parseSuccessJson(res, "Connection failed");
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
  elements.namespaceId.value = creds.namespaceId;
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
