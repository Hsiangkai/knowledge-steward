import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { parseEnv } from "node:util";

/** Invalid or missing configuration; the message tells the user what to set. */
export class ConfigError extends Error {}

export type AuthConfig =
  | { mode: "none" }
  | { mode: "token"; token: string }
  | { mode: "cf-access"; allowedEmail: string };

export interface Config {
  vaultPath: string;
  host: string;
  port: number;
  /** URL prefix the app is served under, e.g. "/knowledge"; "" for the root. */
  basePath: string;
  production: boolean;
  auth: AuthConfig;
  /** Where icons and the web manifest are served from when they must be public (ends with "/"). */
  publicAssetUrl: string | null;
  /** Public URL of the app, used in the exported web manifest. */
  appUrl: string | null;
  autoCommit: boolean;
  ai: { web: boolean };
  claude: { bin: string; model?: string; tokenFile?: string };
  /** Grok provider, listed in Settings next to Claude (hidden when GROK_ENABLED=0). */
  grok: { enabled: boolean; bin: string; model?: string };
  /** Review reminders (Web Push): where keys and devices are kept, and the VAPID contact. */
  push: { dir: string; subject: string };
}

type Env = Record<string, string | undefined>;

const LOCAL_HOSTS = new Set(["127.0.0.1", "localhost", "::1"]);
const MIN_TOKEN = 16;

/** .env files for a mode, highest priority first (earlier files win), in the same order as Vite. */
export const envFilesFor = (mode: string) => [`.env.${mode}.local`, `.env.${mode}`, ".env.local", ".env"];

/**
 * Load the existing .env files in `dir` into `env` without overriding values that are already set,
 * so the real environment beats .env.<mode>.local, then .env.<mode>, then .env.local, then .env.
 * Returns the files that were loaded.
 */
export function loadEnvFiles(dir: string, mode: string, env: Env = process.env): string[] {
  const loaded: string[] = [];
  for (const file of envFilesFor(mode)) {
    const path = join(dir, file);
    if (!existsSync(path)) continue;
    for (const [key, value] of Object.entries(parseEnv(readFileSync(path, "utf8")))) {
      if (env[key] === undefined) env[key] = value;
    }
    loaded.push(file);
  }
  return loaded;
}

const flag = (v: string | undefined, fallback: boolean) => (v === undefined ? fallback : v !== "0" && v.toLowerCase() !== "false");

function readSecret(value: string | undefined, file: string | undefined, home: string): string | undefined {
  if (value) return value.trim();
  if (!file) return undefined;
  const path = resolve(file.replace(/^~/, home));
  try {
    return readFileSync(path, "utf8").trim();
  } catch (e) {
    throw new ConfigError(`Cannot read AUTH_TOKEN_FILE ${path}: ${(e as Error).message}`);
  }
}

function authFrom(env: Env, home: string): AuthConfig {
  const mode = env.AUTH ?? (env.ALLOWED_EMAIL ? "cf-access" : "none");
  if (mode === "none") return { mode };
  if (mode === "cf-access") {
    if (!env.ALLOWED_EMAIL) throw new ConfigError("AUTH=cf-access needs ALLOWED_EMAIL (the Cloudflare Access user allowed in).");
    return { mode, allowedEmail: env.ALLOWED_EMAIL.trim().toLowerCase() };
  }
  if (mode === "token") {
    const token = readSecret(env.AUTH_TOKEN, env.AUTH_TOKEN_FILE, home);
    if (!token) throw new ConfigError("AUTH=token needs AUTH_TOKEN or AUTH_TOKEN_FILE.");
    if (token.length < MIN_TOKEN) throw new ConfigError(`AUTH_TOKEN must be at least ${MIN_TOKEN} characters.`);
    return { mode, token };
  }
  throw new ConfigError(`AUTH must be none, token or cf-access (got "${mode}").`);
}

/** Build and validate the app configuration from environment variables. */
export function loadConfig(env: Env, home: string): Config {
  if (!env.VAULT_PATH) throw new ConfigError("Set VAULT_PATH to your Obsidian vault folder (see .env.example).");
  const port = Number(env.PORT ?? 3141);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new ConfigError(`PORT must be a port number (got "${env.PORT}").`);

  const host = env.HOST ?? "127.0.0.1";
  const auth = authFrom(env, home);
  if (auth.mode === "none" && !LOCAL_HOSTS.has(host)) {
    throw new ConfigError(
      `Refusing to listen on ${host} without authentication: anyone who can reach it could run the AI on your notes. ` +
        "Set AUTH=token (with AUTH_TOKEN) or AUTH=cf-access, or use HOST=127.0.0.1.",
    );
  }

  const path = (env.BASE_PATH ?? "").replace(/^\/*/, "/").replace(/\/+$/, "");
  const assetUrl = env.PUBLIC_ASSET_URL?.trim();

  return {
    vaultPath: resolve(env.VAULT_PATH.replace(/^~/, home)),
    host,
    port,
    basePath: path === "/" ? "" : path,
    production: env.NODE_ENV === "production",
    auth,
    publicAssetUrl: assetUrl ? assetUrl.replace(/\/*$/, "/") : null,
    appUrl: env.APP_URL?.trim() || null,
    autoCommit: flag(env.AUTO_COMMIT, true),
    ai: { web: flag(env.CLAUDE_WEB, true) },
    claude: {
      bin: env.CLAUDE_BIN || "claude",
      model: env.CLAUDE_MODEL || undefined,
      tokenFile: env.CLAUDE_TOKEN_FILE?.replace(/^~/, home) || undefined,
    },
    grok: { enabled: flag(env.GROK_ENABLED, true), bin: env.GROK_BIN || "grok", model: env.GROK_MODEL || undefined },
    push: {
      dir: resolve((env.PUSH_DIR || "~/.config/knowledge-steward/push").replace(/^~/, home)),
      subject: pushSubject(env),
    },
  };
}

/** The VAPID "subject" push services may use to contact the sender: a mailto: or https: URL. */
function pushSubject(env: Env): string {
  const explicit = env.PUSH_SUBJECT?.trim();
  if (explicit) {
    if (!/^(mailto:\S+@\S+|https:\/\/\S+)$/.test(explicit)) throw new ConfigError("PUSH_SUBJECT must be a mailto: or https: URL");
    return explicit;
  }
  const app = env.APP_URL?.trim();
  if (app?.startsWith("https://")) return new URL(app).origin;
  return "mailto:admin@example.com";
}
