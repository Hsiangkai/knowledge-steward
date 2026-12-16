import { describe, it, expect } from "vitest";
import { renderMarkdown } from "../web/src/markdown.ts";

describe("renderMarkdown", () => {
  it("renders wikilinks as internal links, with aliases and headings", () => {
    const html = renderMarkdown("See [[Affine]] and [[mlir/Linalg|linalg]] and [[Rust#Async]].");
    expect(html).toContain('<a class="wikilink" data-target="Affine" href="/?note=Affine">Affine</a>');
    expect(html).toContain('<a class="wikilink" data-target="mlir/Linalg" href="/?note=mlir%2FLinalg">linalg</a>');
    expect(html).toContain('<a class="wikilink" data-target="Rust" href="/?note=Rust">Rust#Async</a>');
  });

  it("does not render wikilinks inside code", () => {
    expect(renderMarkdown("`[[NotALink]]`")).not.toContain("wikilink");
  });

  it("escapes HTML in link text", () => {
    expect(renderMarkdown("[[<b>x</b>]]")).not.toContain("<b>");
  });

  it("strips raw script tags", () => {
    expect(renderMarkdown("<script>alert(1)</script>hi")).not.toContain("<script");
  });
});

describe("callouts", () => {
  it("renders Obsidian callouts with type class and title", () => {
    const html = renderMarkdown("> [!question]\n> What is linalg?\n");
    expect(html).toContain('<div class="callout callout-question">');
    expect(html).toContain('<div class="callout-title">Question</div>');
    expect(html).toContain("What is linalg?");
    expect(html).not.toContain("[!question]");
  });

  it("uses a custom title when given", () => {
    const html = renderMarkdown("> [!tip] Remember this\n> body");
    expect(html).toContain('<div class="callout callout-tip">');
    expect(html).toContain('<div class="callout-title">Remember this</div>');
    expect(html).toContain("body");
  });

  it("leaves ordinary blockquotes alone", () => {
    expect(renderMarkdown("> just a quote")).toContain("<blockquote>");
  });
});

describe("inline tags", () => {
  it("renders #tags as tag links, including nested tags", () => {
    const html = renderMarkdown("Text #inline and #mlir/passes here.");
    expect(html).toContain('<a class="tag-link" data-tag="inline" href="#">#inline</a>');
    expect(html).toContain('<a class="tag-link" data-tag="mlir/passes" href="#">#mlir/passes</a>');
  });

  it("leaves headings, numbers, mid-word hashes and code alone", () => {
    const html = renderMarkdown("# Heading\n\nIssue #123, a#b, `#code`.");
    expect(html).not.toContain("tag-link");
    expect(html).toContain("<h1");
  });
});

describe("mermaid blocks", () => {
  it("renders mermaid code blocks as diagram placeholders keeping the escaped source", () => {
    const html = renderMarkdown("```mermaid\ngraph TD\n  A[Op] --> B<Region>\n```");
    expect(html).toContain('<div class="mermaid-block" data-mermaid="');
    expect(html).toContain("graph TD\n  A[Op] --&gt; B&lt;Region&gt;");
    expect(html).toContain('<pre class="mermaid-src">'); // readable fallback until drawn
    expect(html).not.toContain("<pre><code");
  });

  it("leaves other code blocks as code", () => {
    expect(renderMarkdown("```ts\nconst x = 1;\n```")).toContain("<pre><code");
  });
});

describe("images", () => {
  const ctx = { notePath: "mlir/Dialects.md" };

  it("renders Obsidian image embeds via the attachment endpoint, with optional width", () => {
    const html = renderMarkdown("![[pic.png]] and ![[assets/big.jpg|300]]", ctx);
    expect(html).toContain('<img class="embed" src="/api/attachment?target=pic.png&amp;from=mlir%2FDialects.md" alt="pic.png">');
    expect(html).toContain('src="/api/attachment?target=assets%2Fbig.jpg&amp;from=mlir%2FDialects.md" alt="big.jpg" width="300"');
  });

  it("rewrites relative Markdown images and leaves external ones alone", () => {
    const html = renderMarkdown("![A](img/a.png) ![B](https://example.com/b.png)", ctx);
    expect(html).toContain('src="/api/attachment?target=img%2Fa.png&amp;from=mlir%2FDialects.md" alt="A"');
    expect(html).toContain('src="https://example.com/b.png" alt="B"');
  });

  it("keeps embeds of notes as links", () => {
    expect(renderMarkdown("![[Other note]]", ctx)).toContain('class="wikilink"');
  });
});

describe("text diagrams with a graph version", () => {
  const ascii = "```text\nA\n|\nv\nB --> C\n```";

  it("hides a plain-text diagram when a Mermaid block follows in the same section", () => {
    const html = renderMarkdown(`## Pipeline\n\n${ascii}\n\nSame thing drawn:\n\n\`\`\`mermaid\nflowchart TD\n  A --> B\n\`\`\``);
    expect(html).not.toContain("B --&gt; C");
    expect(html).toContain("mermaid-block");
    expect(html).toContain("Same thing drawn:");
  });

  it("hides it when an image follows in the same section", () => {
    const html = renderMarkdown(`${ascii}\n\n![Pipeline](attachments/p.svg)`, { notePath: "a/b.md" });
    expect(html).not.toContain("B --&gt; C");
    expect(html).toContain("<img");
  });

  it("keeps it when the graph is in a later section, or there is none", () => {
    expect(renderMarkdown(`## One\n\n${ascii}\n\n## Two\n\n\`\`\`mermaid\nflowchart TD\n  A --> B\n\`\`\``)).toContain("B --&gt; C");
    expect(renderMarkdown(ascii)).toContain("B --&gt; C");
  });

  it("keeps text blocks that are not drawings, and other languages", () => {
    const formula = "```text\nold: floor = trunc - x\nnew: floor = trunc - y\n```";
    expect(renderMarkdown(`${formula}\n\n![p](p.svg)`)).toContain("old: floor");
    const code = "```python\nx = a --> b\n```";
    expect(renderMarkdown(`${code}\n\n![p](p.svg)`)).toContain("x = a");
  });
});

describe("external links", () => {
  it("open in a new tab, without giving the page access to the app", () => {
    const html = renderMarkdown('See [the docs](https://example.com/a?b=1&c=2 "Docs") and https://example.org.');
    expect(html).toContain('<a href="https://example.com/a?b=1&amp;c=2" title="Docs" target="_blank" rel="noopener noreferrer">the docs</a>');
    expect(html).toContain('<a href="https://example.org" target="_blank" rel="noopener noreferrer">https://example.org</a>');
  });

  it("leaves relative, anchor and mail links alone", () => {
    const html = renderMarkdown("[top](#intro) [rel](other.md) [mail](mailto:a@example.com)");
    expect(html).not.toContain("target=");
  });
});
