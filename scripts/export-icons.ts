// Copy the app icons and a matching web manifest to a folder you serve publicly (PUBLIC_ASSET_URL),
// for deployments where the app itself sits behind a login that browsers can't pass for icons.
// Usage: npm run icons:export [-- <dir>]   (dir defaults to ICONS_EXPORT_DIR)
import { copyFileSync, mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { buildManifest } from "../server/assets.ts";
import { loadEnvFiles } from "../server/config.ts";

const root = fileURLToPath(new URL("..", import.meta.url));
loadEnvFiles(root, process.env.NODE_ENV ?? "production");

const dir = (process.argv[2] ?? process.env.ICONS_EXPORT_DIR ?? "").replace(/^~/, homedir());
const assetUrl = process.env.PUBLIC_ASSET_URL?.replace(/\/*$/, "/");
const appUrl = process.env.APP_URL;
if (!dir || !assetUrl || !appUrl) {
  console.error("Set ICONS_EXPORT_DIR (or pass a folder), PUBLIC_ASSET_URL and APP_URL (see .env.example).");
  process.exit(1);
}

const icons = join(root, "web", "public", "icons");
mkdirSync(dir, { recursive: true });
for (const file of readdirSync(icons)) copyFileSync(join(icons, file), join(dir, file));
writeFileSync(join(dir, "manifest.json"), JSON.stringify(buildManifest({ startUrl: appUrl, iconBase: assetUrl, shareAction: `${appUrl.replace(/\/*$/, "/")}share` }), null, 2) + "\n");
console.log(`Exported icons and manifest.json to ${dir} (serve it at ${assetUrl}).`);
