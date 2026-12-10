import type { Mermaid } from "mermaid";

let loading: Promise<Mermaid> | null = null;
let counter = 0;

/** Mermaid is large, so it is loaded only when a page actually contains a diagram. */
const loadMermaid = () => (loading ??= import("mermaid").then((m) => m.default));

/** Mermaid theme variables taken from the app's CSS tokens, so diagrams match light and dark mode. */
function themeVariables() {
  const css = getComputedStyle(document.documentElement);
  const v = (name: string) => css.getPropertyValue(name).trim();
  return {
    background: v("--surface"),
    mainBkg: v("--accent-soft"),
    primaryColor: v("--accent-soft"),
    primaryBorderColor: v("--accent"),
    primaryTextColor: v("--ink"),
    secondaryColor: v("--surface"),
    tertiaryColor: v("--raised"),
    lineColor: v("--muted"),
    textColor: v("--ink"),
    nodeTextColor: v("--ink"),
    clusterBkg: v("--surface"),
    clusterBorder: v("--line-2"),
    edgeLabelBackground: v("--surface"),
    noteBkgColor: v("--raised"),
    noteBorderColor: v("--line-2"),
    actorBkg: v("--accent-soft"),
    actorBorder: v("--accent"),
    fontFamily: v("--font-ui"),
    fontSize: "14px",
  };
}

/** Draw every ```mermaid placeholder under `root` that isn't drawn for the current color scheme yet. */
export async function renderDiagrams(root: HTMLElement, scheme: string): Promise<void> {
  const blocks = [...root.querySelectorAll<HTMLElement>(".mermaid-block")].filter((b) => b.dataset.rendered !== scheme);
  if (!blocks.length) return;
  const mermaid = await loadMermaid();
  mermaid.initialize({ startOnLoad: false, securityLevel: "strict", theme: "base", themeVariables: themeVariables() });
  for (const block of blocks) {
    const source = block.dataset.mermaid ?? "";
    const id = `mmd-${++counter}`;
    try {
      const { svg } = await mermaid.render(id, source);
      block.innerHTML = svg;
      block.classList.remove("error");
    } catch (e) {
      document.getElementById(`d${id}`)?.remove(); // mermaid leaves its scratch element behind on errors
      const pre = document.createElement("pre");
      pre.className = "mermaid-src";
      pre.textContent = source;
      const msg = document.createElement("div");
      msg.className = "mermaid-error";
      msg.textContent = `Diagram could not be drawn: ${(e as Error).message.split("\n")[0]}`;
      block.replaceChildren(msg, pre);
      block.classList.add("error");
    }
    block.dataset.rendered = scheme;
  }
}
