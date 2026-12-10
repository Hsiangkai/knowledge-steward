import { describe, it, expect, vi, afterEach } from "vitest";
import { AuthExpiredError, request } from "../web/src/http.ts";

afterEach(() => vi.unstubAllGlobals());

describe("request", () => {
  it("passes through normal responses and asks not to follow redirects", async () => {
    const fetchMock = vi.fn(async () => new Response("ok", { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    const res = await request("/api/tree");
    expect(await res.text()).toBe("ok");
    expect(fetchMock).toHaveBeenCalledWith("/api/tree", expect.objectContaining({ redirect: "manual" }));
  });

  it("treats a redirect (Cloudflare Access login) as an expired session and announces it", async () => {
    const redirect = { type: "opaqueredirect", status: 0, ok: false } as Response;
    vi.stubGlobal("fetch", vi.fn(async () => redirect));
    const seen = vi.fn();
    const target = new EventTarget();
    vi.stubGlobal("window", target);
    target.addEventListener("ks:auth-expired", seen);
    await expect(request("/api/tree")).rejects.toBeInstanceOf(AuthExpiredError);
    expect(seen).toHaveBeenCalledTimes(1);
  });
});
