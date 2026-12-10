import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ConfigError, envFilesFor, loadConfig, loadEnvFiles } from "../server/config.ts";

const HOME = "/home/user";
const base = { VAULT_PATH: "/data/vault" };

describe("loadConfig", () => {
  it("applies safe defaults", () => {
    expect(loadConfig(base, HOME)).toEqual({
      vaultPath: "/data/vault",
      host: "127.0.0.1",
      port: 3141,
      basePath: "",
      production: false,
      auth: { mode: "none" },
      publicAssetUrl: null,
      appUrl: null,
      autoCommit: true,
      ai: { web: true },
      claude: { bin: "claude", model: undefined, tokenFile: undefined },
      grok: { enabled: true, bin: "grok", model: undefined },
      push: { dir: "/home/user/.config/knowledge-steward/push", subject: "mailto:admin@example.com" },
    });
  });

  it("keeps push keys in a private directory and names the sender", () => {
    expect(loadConfig({ ...base, APP_URL: "https://kb.example.com/app/" }, HOME).push.subject).toBe("https://kb.example.com");
    expect(loadConfig({ ...base, PUSH_DIR: "~/push", PUSH_SUBJECT: "mailto:me@example.org" }, HOME).push).toEqual({
      dir: "/home/user/push",
      subject: "mailto:me@example.org",
    });
    expect(() => loadConfig({ ...base, PUSH_SUBJECT: "me@example.org" }, HOME)).toThrow(ConfigError);
  });

  it("offers Grok in Settings and hides it when GROK_ENABLED is off", () => {
    expect(loadConfig(base, HOME).grok.enabled).toBe(true);
    expect(loadConfig({ ...base, GROK_ENABLED: "0" }, HOME).grok.enabled).toBe(false);
    expect(loadConfig({ ...base, GROK_ENABLED: "false" }, HOME).grok.enabled).toBe(false);
    expect(loadConfig({ ...base, GROK_BIN: "/opt/grok", GROK_MODEL: "grok-4.6" }, HOME).grok).toEqual({
      enabled: true,
      bin: "/opt/grok",
      model: "grok-4.6",
    });
  });

  it("requires VAULT_PATH and expands ~", () => {
    expect(() => loadConfig({}, HOME)).toThrow(ConfigError);
    expect(loadConfig({ VAULT_PATH: "~/notes" }, HOME).vaultPath).toBe("/home/user/notes");
  });

  it("normalizes base path and asset URL", () => {
    const c = loadConfig({ ...base, BASE_PATH: "knowledge/", PUBLIC_ASSET_URL: "https://example.com/assets" }, HOME);
    expect(c.basePath).toBe("/knowledge");
    expect(c.publicAssetUrl).toBe("https://example.com/assets/");
    expect(loadConfig({ ...base, BASE_PATH: "/" }, HOME).basePath).toBe("");
  });

  it("reads numbers and flags", () => {
    const c = loadConfig({ ...base, PORT: "8080", NODE_ENV: "production", AUTO_COMMIT: "0", CLAUDE_WEB: "0", CLAUDE_MODEL: "sonnet" }, HOME);
    expect(c).toMatchObject({ port: 8080, production: true, autoCommit: false, ai: { web: false }, claude: { model: "sonnet" } });
    expect(() => loadConfig({ ...base, PORT: "eighty" }, HOME)).toThrow(/PORT/);
  });

  describe("auth", () => {
    it("uses Cloudflare Access when ALLOWED_EMAIL is set (backward compatible)", () => {
      expect(loadConfig({ ...base, ALLOWED_EMAIL: "Me@Example.com" }, HOME).auth).toEqual({ mode: "cf-access", allowedEmail: "me@example.com" });
    });

    it("validates each mode's requirements", () => {
      expect(() => loadConfig({ ...base, AUTH: "cf-access" }, HOME)).toThrow(/ALLOWED_EMAIL/);
      expect(() => loadConfig({ ...base, AUTH: "token" }, HOME)).toThrow(/AUTH_TOKEN/);
      expect(() => loadConfig({ ...base, AUTH: "token", AUTH_TOKEN: "short" }, HOME)).toThrow(/at least 16/);
      expect(() => loadConfig({ ...base, AUTH: "magic" }, HOME)).toThrow(/AUTH/);
      expect(loadConfig({ ...base, AUTH: "token", AUTH_TOKEN: "a-long-enough-secret" }, HOME).auth).toEqual({
        mode: "token",
        token: "a-long-enough-secret",
      });
    });

    it("refuses to listen on a non-local address without authentication", () => {
      expect(() => loadConfig({ ...base, HOST: "0.0.0.0" }, HOME)).toThrow(/without authentication/);
      expect(() => loadConfig({ ...base, HOST: "192.168.1.5" }, HOME)).toThrow(ConfigError);
      expect(loadConfig({ ...base, HOST: "localhost" }, HOME).host).toBe("localhost");
      expect(loadConfig({ ...base, HOST: "::1" }, HOME).host).toBe("::1");
      expect(loadConfig({ ...base, HOST: "0.0.0.0", AUTH: "token", AUTH_TOKEN: "a-long-enough-secret" }, HOME).host).toBe("0.0.0.0");
    });
  });
});

describe("env files", () => {
  let dir: string;
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "ks-env-"));
  });
  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it("lists files from most to least specific", () => {
    expect(envFilesFor("production")).toEqual([".env.production.local", ".env.production", ".env.local", ".env"]);
  });

  it("loads existing files; earlier files and the real environment win", async () => {
    await writeFile(join(dir, ".env"), "A=base\nB=base\nC=base\n");
    await writeFile(join(dir, ".env.local"), "B=local\nC=local\n");
    await writeFile(join(dir, ".env.development.local"), "C=dev-local\n");
    const env: Record<string, string | undefined> = { A: "real" };
    expect(loadEnvFiles(dir, "development", env)).toEqual([".env.development.local", ".env.local", ".env"]);
    expect(env).toEqual({ A: "real", B: "local", C: "dev-local" });
  });
});
