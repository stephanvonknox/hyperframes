import type { Hono } from "hono";

/** The optional chat service runs separately from the unauthenticated Studio API. */
export function registerChatProxyRoutes(api: Hono, chatServerUrl?: string): void {
  for (const [route, upstreamPath] of [
    ["/chat", "/chat"],
    ["/chat/vision", "/vision"],
    ["/chat/source", "/source"],
  ] as const) {
    api.post(route, async (c) => {
      if (!chatServerUrl) {
        return c.json({ error: "Assistant is not configured on this local Studio server." }, 503);
      }
      let target: URL;
      try {
        target = new URL(upstreamPath, chatServerUrl);
        if (!/^https?:$/.test(target.protocol)) throw new Error("invalid protocol");
        target.search = new URL(c.req.url).search;
      } catch {
        return c.json({ error: "Assistant service URL is invalid." }, 503);
      }
      const headers = new Headers();
      const contentType = c.req.header("content-type");
      if (contentType) headers.set("content-type", contentType);
      try {
        const upstream = await fetch(target, {
          method: "POST",
          headers,
          body: c.req.raw.body,
          duplex: "half",
          signal: AbortSignal.timeout(route === "/chat/source" ? 240_000 : 90_000),
        } as RequestInit & { duplex: "half" });
        const responseHeaders = new Headers({ "Cache-Control": "no-store" });
        const responseType = upstream.headers.get("content-type");
        if (responseType) responseHeaders.set("content-type", responseType);
        return new Response(upstream.body, { status: upstream.status, headers: responseHeaders });
      } catch {
        return c.json({ error: "Assistant service is unavailable." }, 502);
      }
    });
  }
}
