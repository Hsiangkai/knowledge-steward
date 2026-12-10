import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { fileURLToPath } from "node:url";
import { buildApp } from "./app.ts";
import { Vault } from "./vault.ts";
import { autoCommit as gitCommit, withAutoCommit } from "./git.ts";
import { VaultWatcher } from "./watcher.ts";
import { CardStore } from "./cards.ts";
import { SettingsStore } from "./settings.ts";
import { ChatStore } from "./chats.ts";
import { PushStore, remindIfDue } from "./push.ts";
import { claudeProvider, grokProvider } from "./providers.ts";
import { ConfigError, loadConfig, loadEnvFiles, type Config } from "./config.ts";

const projectDir = fileURLToPath(new URL("..", import.meta.url));
const mode = process.env.NODE_ENV ?? "development";
const envFiles = loadEnvFiles(projectDir, mode);

let config: Config;
try {
  config = loadConfig(process.env, homedir());
} catch (e) {
  if (!(e instanceof ConfigError)) throw e;
  console.error(`knowledge-steward: ${e.message}`);
  process.exit(1);
}

const { vaultPath } = config;

// A long-lived token from `claude setup-token`, for running where the keychain login is unusable (launchd).
let claudeEnv: Record<string, string> | undefined;
if (config.claude.tokenFile) {
  try {
    claudeEnv = { CLAUDE_CODE_OAUTH_TOKEN: readFileSync(config.claude.tokenFile, "utf8").trim() };
  } catch (e) {
    console.warn(`knowledge-steward: cannot read CLAUDE_TOKEN_FILE ${config.claude.tokenFile}: ${(e as Error).message}`);
  }
}

const watcher = new VaultWatcher(vaultPath);
watcher.start();

const cards = new CardStore(vaultPath);
const settings = new SettingsStore(vaultPath);
const push = new PushStore(config.push.dir, { subject: config.push.subject });

const app = buildApp({
  vault: new Vault(vaultPath),
  providers: [
    claudeProvider(vaultPath, { bin: config.claude.bin, defaultModel: config.claude.model, env: claudeEnv, web: config.ai.web }),
    ...(config.grok.enabled
      ? [grokProvider(vaultPath, { bin: config.grok.bin, defaultModel: config.grok.model, web: config.ai.web })]
      : []),
  ],
  wrapRunner: config.autoCommit ? (runner, provider) => withAutoCommit(runner, vaultPath, provider.name) : undefined,
  watcher,
  cards,
  settings,
  chats: new ChatStore(vaultPath),
  push,
  commit: config.autoCommit ? (files, message) => gitCommit(vaultPath, files, message) : undefined,
  basePath: config.basePath,
  publicAssetUrl: config.publicAssetUrl,
  allowedEmail: config.auth.mode === "cf-access" ? config.auth.allowedEmail : undefined,
  authToken: config.auth.mode === "token" ? config.auth.token : undefined,
  staticDir: config.production ? fileURLToPath(new URL("../dist", import.meta.url)) : undefined,
});

await app.listen({ port: config.port, host: config.host });

// Daily review reminder: checked every minute, sent once a day at the hour chosen in Settings.
const reminders = {
  push,
  reminderHour: async () => (await settings.get()).reminderHour,
  dueCount: async () => {
    const { counts } = await cards.queue(undefined, await settings.get());
    return counts.due + counts.new;
  },
  appUrl: `${config.basePath}/`,
};
setInterval(() => remindIfDue(reminders).catch((e) => console.error("review reminder failed:", e)), 60_000).unref();
console.log(
  `knowledge-steward: mode=${mode} env=[${envFiles.join(", ") || "none"}] vault=${vaultPath}` +
    ` auth=${config.auth.mode} auto-commit=${config.autoCommit} web=${config.ai.web}` +
    ` http://${config.host}:${config.port}${config.basePath}/`,
);
