import { describe, it } from "node:test";
import assert from "node:assert/strict";
import worker from "../pages/dist/_worker.js";

function createMockEnv(store = {}) {
  const calls = [];
  return {
    calls,
    env: {
      DB: {
        prepare(sql) {
          return {
            bind(...params) {
              return {
                async first() {
                  calls.push({ sql, params });
                  const slug = params[0];
                  if (!Object.hasOwn(store, slug)) {
                    return null;
                  }
                  return { url: store[slug] };
                },
              };
            },
          };
        },
      },
    },
  };
}

function makeRequest(path, method = "GET") {
  return new Request(`https://s.egodevnull.com${path}`, { method });
}

describe("Cloudflare Pages redirect worker", () => {
  it("redirects GET / to https://egodevnull.com with 302 and X-Robots-Tag", async () => {
    const { env, calls } = createMockEnv();
    const res = await worker.fetch(makeRequest("/"), env);

    assert.equal(res.status, 302);
    assert.equal(res.headers.get("Location"), "https://egodevnull.com");
    assert.equal(res.headers.get("Cache-Control"), "no-store");
    assert.equal(res.headers.get("X-Robots-Tag"), "noindex, nofollow");
    assert.equal(calls.length, 0);
  });

  it("serves GET /robots.txt with Disallow: / and X-Robots-Tag", async () => {
    const { env, calls } = createMockEnv();
    const res = await worker.fetch(makeRequest("/robots.txt"), env);

    assert.equal(res.status, 200);
    assert.match(res.headers.get("Content-Type") || "", /^text\/plain/);
    assert.equal(res.headers.get("X-Robots-Tag"), "noindex, nofollow");
    const body = await res.text();
    assert.ok(body.includes("Disallow: /"));
    assert.equal(calls.length, 0);
  });

  it("serves HEAD /robots.txt with empty body", async () => {
    const { env, calls } = createMockEnv();
    const res = await worker.fetch(makeRequest("/robots.txt", "HEAD"), env);

    assert.equal(res.status, 200);
    assert.equal(res.headers.get("X-Robots-Tag"), "noindex, nofollow");
    assert.equal(await res.text(), "");
    assert.equal(calls.length, 0);
  });

  it("redirects GET /demo to the D1 target with no-store and X-Robots-Tag", async () => {
    const { env, calls } = createMockEnv({ demo: "https://example.com/page?a=1" });
    const res = await worker.fetch(makeRequest("/demo"), env);

    assert.equal(res.status, 302);
    assert.equal(res.headers.get("Location"), "https://example.com/page?a=1");
    assert.equal(res.headers.get("Cache-Control"), "no-store");
    assert.equal(res.headers.get("X-Robots-Tag"), "noindex, nofollow");
    assert.equal(await res.text(), "");
    assert.equal(calls.length, 1);
    assert.deepEqual(calls[0].params, ["demo"]);
  });

  it("resolves trailing slash GET /demo/ cleanly", async () => {
    const { env, calls } = createMockEnv({ demo: "https://example.com/trailing" });
    const res = await worker.fetch(makeRequest("/demo/"), env);

    assert.equal(res.status, 302);
    assert.equal(res.headers.get("Location"), "https://example.com/trailing");
    assert.equal(res.headers.get("X-Robots-Tag"), "noindex, nofollow");
    assert.equal(calls.length, 1);
    assert.deepEqual(calls[0].params, ["demo"]);
  });

  it("handles HEAD /demo with 302, Location header, and empty body", async () => {
    const { env, calls } = createMockEnv({ demo: "https://example.com/head-target" });
    const res = await worker.fetch(makeRequest("/demo", "HEAD"), env);

    assert.equal(res.status, 302);
    assert.equal(res.headers.get("Location"), "https://example.com/head-target");
    assert.equal(res.headers.get("Cache-Control"), "no-store");
    assert.equal(res.headers.get("X-Robots-Tag"), "noindex, nofollow");
    assert.equal(await res.text(), "");
    assert.equal(calls.length, 1);
    assert.deepEqual(calls[0].params, ["demo"]);
  });

  it("returns 404 with X-Robots-Tag for missing valid slugs", async () => {
    const { env, calls } = createMockEnv({});
    const res = await worker.fetch(makeRequest("/nonexistent"), env);

    assert.equal(res.status, 404);
    assert.equal(res.headers.get("X-Robots-Tag"), "noindex, nofollow");
    assert.equal(calls.length, 1);
    assert.deepEqual(calls[0].params, ["nonexistent"]);
  });

  it("fast-fails invalid slugs with 404 without querying D1", async () => {
    const invalidPaths = [
      "/wp-login.php",
      "/.env",
      "/a/b",
      "/favicon.ico",
      `/${"a".repeat(65)}`,
    ];

    for (const path of invalidPaths) {
      const { env, calls } = createMockEnv();
      const res = await worker.fetch(makeRequest(path), env);

      assert.equal(res.status, 404, `Expected 404 for ${path}`);
      assert.equal(res.headers.get("X-Robots-Tag"), "noindex, nofollow");
      assert.equal(calls.length, 0, `Expected 0 D1 reads for ${path}`);
    }
  });

  it("returns 405 with Allow: GET, HEAD and X-Robots-Tag for non-read methods", async () => {
    for (const method of ["POST", "PUT", "DELETE", "PATCH", "OPTIONS"]) {
      const { env, calls } = createMockEnv({ demo: "https://example.com" });
      const res = await worker.fetch(makeRequest("/demo", method), env);

      assert.equal(res.status, 405, `Expected 405 for ${method}`);
      assert.equal(res.headers.get("Allow"), "GET, HEAD");
      assert.equal(res.headers.get("X-Robots-Tag"), "noindex, nofollow");
      assert.equal(calls.length, 0);
    }
  });

  it("returns 500 rather than redirecting for unsafe or self-looping D1 targets", async () => {
    const badTargets = {
      xss: "javascript:alert(1)",
      dataurl: "data:text/html,<script>alert(1)</script>",
      malformed: "not-a-valid-url",
      selfloop: "https://s.egodevnull.com/x",
      selfloopUpper: "https://S.EGODEVNULL.COM/y",
    };

    for (const slug of Object.keys(badTargets)) {
      const { env } = createMockEnv(badTargets);
      const res = await worker.fetch(makeRequest(`/${slug}`), env);

      assert.equal(res.status, 500, `Expected 500 for slug ${slug}`);
      assert.equal(res.headers.get("X-Robots-Tag"), "noindex, nofollow");
      assert.equal(res.headers.get("Location"), null);
    }
  });
});
