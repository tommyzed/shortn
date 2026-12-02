import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  ALPHABET,
  SHORT_ORIGIN,
  SLUG_REGEX,
  d1QueryUrl,
  generateSlug,
  validateSlug,
  validateTargetUrl,
} from "../extension/lib/utils.js";

describe("extension utils", () => {
  it("exports expected constants", () => {
    assert.equal(SHORT_ORIGIN, "https://s.egodevnull.com");
    assert.equal(ALPHABET, "abcdefghjkmnpqrstuvwxyz23456789");
    assert.equal(ALPHABET.length, 31);
    assert.ok(SLUG_REGEX instanceof RegExp);
  });

  it("generateSlug respects length, unambiguous alphabet, and randomness", () => {
    const forbidden = /[01ilo]/;
    const allowed = new Set(ALPHABET);
    const seen = new Set();

    for (let i = 0; i < 100; i += 1) {
      const slug = generateSlug();
      assert.equal(slug.length, 6);
      assert.equal(forbidden.test(slug), false);
      for (const ch of slug) {
        assert.ok(allowed.has(ch), `Unexpected char ${ch}`);
      }
      seen.add(slug);
    }

    // 100 draws from 31^6 (~887M) space should produce high uniqueness.
    assert.ok(seen.size >= 95);

    const customLen = generateSlug(12);
    assert.equal(customLen.length, 12);
  });

  it("validateTargetUrl accepts http/https and rejects unsafe or self-looping URLs", () => {
    const okHttps = validateTargetUrl("  https://example.com/path?x=1  ");
    assert.deepEqual(okHttps, { valid: true, url: "https://example.com/path?x=1" });

    const okHttp = validateTargetUrl("http://egodevnull.com");
    assert.deepEqual(okHttp, { valid: true, url: "http://egodevnull.com/" });

    const rejectedInputs = [
      "",
      "   ",
      "not a url",
      "javascript:alert(1)",
      "data:text/plain,hello",
      "file:///etc/passwd",
      "https://s.egodevnull.com/abc",
      "https://S.EGODEVNULL.COM/abc",
    ];

    for (const input of rejectedInputs) {
      const result = validateTargetUrl(input);
      assert.equal(result.valid, false, `Expected rejection for ${input}`);
      assert.ok(typeof result.error === "string" && result.error.length > 0);
    }
  });

  it("validateSlug allows empty string and valid slugs, rejects invalid characters or length", () => {
    assert.deepEqual(validateSlug(""), { valid: true, slug: "" });
    assert.deepEqual(validateSlug("   "), { valid: true, slug: "" });
    assert.deepEqual(validateSlug("  abc-123_XYZ  "), { valid: true, slug: "abc-123_XYZ" });
    assert.deepEqual(validateSlug("a".repeat(64)), { valid: true, slug: "a".repeat(64) });

    const invalidSlugs = [
      "has space",
      "a/b",
      "wp-login.php",
      ".env",
      "hello!",
      "a".repeat(65),
    ];

    for (const input of invalidSlugs) {
      const result = validateSlug(input);
      assert.equal(result.valid, false, `Expected rejection for ${input}`);
      assert.ok(typeof result.error === "string" && result.error.length > 0);
    }
  });

  it("d1QueryUrl builds encoded Cloudflare D1 query endpoint URL", () => {
    const url = d1QueryUrl("acct/1", "db 2");
    assert.equal(
      url,
      "https://api.cloudflare.com/client/v4/accounts/acct%2F1/d1/database/db%202/query"
    );
  });
});
