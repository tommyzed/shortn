export const SHORT_ORIGIN = "https://s.egodevnull.com";
export const SLUG_REGEX = /^[a-zA-Z0-9_-]{1,64}$/;
export const ALPHABET = "abcdefghjkmnpqrstuvwxyz23456789";

/**
 * Generates an unbiased random slug using Web Crypto rejection sampling.
 * @param {number} [length=6]
 * @returns {string}
 */
export function generateSlug(length = 6) {
  if (!Number.isInteger(length) || length < 1 || length > 64) {
    throw new RangeError("Slug length must be an integer between 1 and 64.");
  }

  const maxValid = Math.floor(256 / ALPHABET.length) * ALPHABET.length;
  const result = [];
  const buf = new Uint8Array(length * 2);

  while (result.length < length) {
    globalThis.crypto.getRandomValues(buf);
    for (let i = 0; i < buf.length && result.length < length; i += 1) {
      if (buf[i] < maxValid) {
        result.push(ALPHABET[buf[i] % ALPHABET.length]);
      }
    }
  }

  return result.join("");
}

/**
 * Validates and normalizes a destination URL for redirection.
 * @param {string} rawUrl
 * @returns {{ valid: true, url: string } | { valid: false, error: string }}
 */
export function validateTargetUrl(rawUrl) {
  const trimmed = typeof rawUrl === "string" ? rawUrl.trim() : "";
  if (!trimmed) {
    return { valid: false, error: "Destination URL is required." };
  }

  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { valid: false, error: "Enter a valid http:// or https:// URL." };
  }

  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return { valid: false, error: "Only http:// and https:// URLs are allowed." };
  }

  if (parsed.hostname.toLowerCase() === "s.egodevnull.com") {
    return { valid: false, error: "Cannot shorten URLs pointing to s.egodevnull.com." };
  }

  return { valid: true, url: parsed.toString() };
}

/**
 * Validates an optional custom slug (blank string means auto-generate).
 * @param {string} rawSlug
 * @returns {{ valid: true, slug: string } | { valid: false, error: string }}
 */
export function validateSlug(rawSlug) {
  const slug = typeof rawSlug === "string" ? rawSlug.trim() : "";
  if (slug === "") {
    return { valid: true, slug: "" };
  }

  if (!SLUG_REGEX.test(slug)) {
    return {
      valid: false,
      error: "Slug must be 1-64 characters using only letters, numbers, '-' or '_'.",
    };
  }

  return { valid: true, slug };
}

/**
 * Builds the Cloudflare KV namespace REST API base URL.
 * @param {string} accountId
 * @param {string} namespaceId
 * @returns {string}
 */
export function kvBaseUrl(accountId, namespaceId) {
  return `https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(accountId)}/storage/kv/namespaces/${encodeURIComponent(namespaceId)}`;
}
