const ROOT_REDIRECT = "https://egodevnull.com";
const SHORT_HOST = "s.egodevnull.com";
const SLUG_REGEX = /^[a-zA-Z0-9_-]{1,64}$/;
const ROBOTS_BODY = "User-agent: *\nDisallow: /\n";

function withBaseHeaders(extra = {}) {
  return {
    "X-Robots-Tag": "noindex, nofollow",
    ...extra,
  };
}

function textResponse(body, status, isHead, extraHeaders = {}) {
  return new Response(isHead ? null : body, {
    status,
    headers: withBaseHeaders({
      "Content-Type": "text/plain; charset=utf-8",
      ...extraHeaders,
    }),
  });
}

export default {
  async fetch(request, env) {
    const method = request.method.toUpperCase();
    if (method !== "GET" && method !== "HEAD") {
      return textResponse("Method Not Allowed", 405, false, {
        Allow: "GET, HEAD",
      });
    }

    const isHead = method === "HEAD";
    const url = new URL(request.url);

    if (url.pathname === "/robots.txt") {
      return textResponse(ROBOTS_BODY, 200, isHead);
    }

    const slug = url.pathname.replace(/^\/+|\/+$/g, "");
    if (slug === "") {
      return new Response(null, {
        status: 302,
        headers: withBaseHeaders({
          Location: ROOT_REDIRECT,
          "Cache-Control": "no-store",
        }),
      });
    }

    // Validate slug format before hitting KV so scanner traffic does not burn read quota.
    if (!SLUG_REGEX.test(slug)) {
      return textResponse("Not Found", 404, isHead);
    }

    const target = await env.LINKS.get(slug);
    if (!target || !target.trim()) {
      return textResponse("Not Found", 404, isHead);
    }

    const trimmed = target.trim();
    let parsed;
    try {
      parsed = new URL(trimmed);
    } catch {
      return textResponse("Invalid Redirect Target", 500, isHead);
    }

    const isHttp = parsed.protocol === "http:" || parsed.protocol === "https:";
    const isSelfLoop = parsed.hostname.toLowerCase() === SHORT_HOST;
    if (!isHttp || isSelfLoop) {
      return textResponse("Invalid Redirect Target", 500, isHead);
    }

    return new Response(null, {
      status: 302,
      headers: withBaseHeaders({
        Location: trimmed,
        "Cache-Control": "no-store",
      }),
    });
  },
};
