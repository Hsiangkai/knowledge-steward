import { useEffect, useRef, useState, type MouseEventHandler } from "react";
import { renderDiagrams } from "./diagrams.ts";
import { openLightbox } from "./Lightbox.tsx";

const DARK = "(prefers-color-scheme: dark)";

function useColorScheme(): string {
  const [scheme, setScheme] = useState(() => (window.matchMedia(DARK).matches ? "dark" : "light"));
  useEffect(() => {
    const mq = window.matchMedia(DARK);
    const onChange = () => setScheme(mq.matches ? "dark" : "light");
    mq.addEventListener("change", onChange);
    return () => mq.removeEventListener("change", onChange);
  }, []);
  return scheme;
}

interface Props {
  html: string;
  className?: string;
  as?: "div" | "article";
  onClick?: MouseEventHandler<HTMLElement>;
  /** Draw ```mermaid diagrams; off while text is still streaming in. */
  diagrams?: boolean;
}

/** Rendered Markdown HTML, with Mermaid diagrams drawn in place. */
export function Prose({ html, className, as: Tag = "div", onClick, diagrams = true }: Props) {
  const ref = useRef<HTMLElement>(null);
  const scheme = useColorScheme();

  useEffect(() => {
    if (diagrams && ref.current) renderDiagrams(ref.current, scheme);
  }, [html, diagrams, scheme]);

  // Images and drawn diagrams open full-screen; other clicks go to the caller (e.g. wikilinks).
  const handleClick: MouseEventHandler<HTMLElement> = (e) => {
    const target = e.target as Element;
    const image = target.closest("img");
    const diagram = target.closest(".mermaid-block:not(.error)")?.querySelector("svg");
    if (image && !image.closest("a")) {
      e.preventDefault();
      return openLightbox({ kind: "image", src: image.currentSrc || image.src, alt: image.alt });
    }
    if (diagram) {
      e.preventDefault();
      return openLightbox({ kind: "svg", markup: diagram.outerHTML, alt: "Diagram" });
    }
    onClick?.(e);
  };

  return <Tag ref={ref as never} className={className} onClick={handleClick} dangerouslySetInnerHTML={{ __html: html }} />;
}
