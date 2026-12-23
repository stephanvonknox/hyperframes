import { afterEach, describe, expect, it, vi } from "vitest";
import { Hono } from "hono";
import { registerChatProxyRoutes } from "./chatProxy";

afterEach(() => vi.unstubAllGlobals());

describe("local chat bridge", () => {
  it("explains missing configuration instead of returning an unexplained 404", async () => {
    const app = new Hono();
    registerChatProxyRoutes(app);
    const response = await app.request("http://localhost/chat/vision", { method: "POST" });
    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({
      error: "Assistant is not configured on this local Studio server.",
    });
  });

  it("streams source bytes to the configured service and preserves the request", async () => {
    const forward = vi.fn(async (url: URL, init: RequestInit) => {
      expect(url.toString()).toBe("http://127.0.0.1:4174/source?request=review");
      expect(init.headers).toEqual(new Headers({ "content-type": "video/mp4" }));
      expect(await new Response(init.body).text()).toBe("video-bytes");
      return Response.json({ analysis: "frame evidence" });
    });
    vi.stubGlobal("fetch", forward);
    const app = new Hono();
    registerChatProxyRoutes(app, "http://127.0.0.1:4174");
    const response = await app.request("http://localhost/chat/source?request=review", {
      method: "POST",
      headers: { "content-type": "video/mp4" },
      body: "video-bytes",
    });
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.json()).toEqual({ analysis: "frame evidence" });
    expect(forward).toHaveBeenCalledTimes(1);
  });
});
