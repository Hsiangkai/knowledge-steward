export interface Manifest {
  name: string;
  short_name: string;
  description: string;
  start_url: string;
  scope: string;
  display: "standalone";
  background_color: string;
  theme_color: string;
  icons: { src: string; sizes: string; type: string; purpose: string }[];
  /** Lets an installed app appear in the system Share menu (Android). */
  share_target?: {
    action: string;
    method: "POST";
    enctype: "multipart/form-data";
    params: { title: string; text: string; url: string; files: { name: string; accept: string[] }[] };
  };
}

/** Web app manifest; `iconBase` is where icon files live, relative to the manifest or absolute. */
export function buildManifest(o: { startUrl: string; iconBase: string; shareAction?: string }): Manifest {
  return {
    ...(o.shareAction
      ? {
          share_target: {
            action: o.shareAction,
            method: "POST" as const,
            enctype: "multipart/form-data" as const,
            params: {
              title: "title",
              text: "text",
              url: "url",
              files: [{ name: "files", accept: ["image/*", "application/pdf", "text/*", ".md", ".csv", ".json"] }],
            },
          },
        }
      : {}),
    name: "Knowledge Steward",
    short_name: "Knowledge",
    description: "Browse, grow and review your Obsidian knowledge base with an AI assistant.",
    start_url: o.startUrl,
    scope: o.startUrl,
    display: "standalone",
    background_color: "#f5efe4",
    theme_color: "#f5efe4",
    icons: [
      { src: `${o.iconBase}icon.svg`, sizes: "any", type: "image/svg+xml", purpose: "any" },
      { src: `${o.iconBase}icon-192.png`, sizes: "192x192", type: "image/png", purpose: "any maskable" },
      { src: `${o.iconBase}icon-512.png`, sizes: "512x512", type: "image/png", purpose: "any maskable" },
    ],
  };
}

/**
 * Point the page's icon and manifest links at a public asset URL (e.g. when the app sits behind a
 * login that browsers can't pass when fetching icons). Without one, the page is left unchanged.
 */
export function rewriteIndexHtml(html: string, publicAssetUrl: string | null): string {
  if (!publicAssetUrl) return html;
  return html
    .replace(/href="icons\//g, `href="${publicAssetUrl}`)
    .replace(/href="api\/manifest\.webmanifest"/g, `href="${publicAssetUrl}manifest.json"`);
}
