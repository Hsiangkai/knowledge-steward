import { useEffect, useState } from "react";
import { Icon } from "./icons.tsx";

export type LightboxItem = { kind: "image"; src: string; alt: string } | { kind: "svg"; markup: string; alt: string };

const EVENT = "ks:lightbox";

/** Ask the app-wide lightbox to show an image or diagram. */
export function openLightbox(item: LightboxItem) {
  window.dispatchEvent(new CustomEvent<LightboxItem>(EVENT, { detail: item }));
}

/** Full-screen viewer for images and diagrams: click toggles fit/actual size; Esc or the scrim closes. */
export function Lightbox() {
  const [item, setItem] = useState<LightboxItem | null>(null);
  const [actual, setActual] = useState(false);

  useEffect(() => {
    const onOpen = (e: Event) => {
      setItem((e as CustomEvent<LightboxItem>).detail);
      setActual(false);
    };
    window.addEventListener(EVENT, onOpen);
    return () => window.removeEventListener(EVENT, onOpen);
  }, []);

  useEffect(() => {
    if (!item) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setItem(null);
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [item]);

  if (!item) return null;

  return (
    <div
      className={`lightbox ${actual ? "actual" : ""}`}
      role="dialog"
      aria-modal="true"
      aria-label={item.alt || "Image"}
      onClick={(e) => e.target === e.currentTarget && setItem(null)}
    >
      <button className="icon-btn lightbox-close" aria-label="Close" onClick={() => setItem(null)}>
        <Icon name="close" />
      </button>
      <div className="lightbox-stage" onClick={(e) => e.target === e.currentTarget && setItem(null)}>
        {item.kind === "image" ? (
          <img src={item.src} alt={item.alt} onClick={() => setActual((a) => !a)} />
        ) : (
          <div className="lightbox-svg" onClick={() => setActual((a) => !a)} dangerouslySetInnerHTML={{ __html: item.markup }} />
        )}
      </div>
      {item.alt && <div className="lightbox-caption">{item.alt}</div>}
    </div>
  );
}
