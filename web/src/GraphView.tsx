import { useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import {
  forceCollide,
  forceLink,
  forceManyBody,
  forceSimulation,
  forceX,
  forceY,
  type Simulation,
  type SimulationLinkDatum,
  type SimulationNodeDatum,
} from "d3-force";
import { api } from "./api.ts";
import { categoryColors, neighborhood, type GraphData, type GraphNode } from "./graph.ts";
import { Icon } from "./icons.tsx";
import { useUI } from "./ui.tsx";

interface Props {
  /** Note to center on (from a note's Graph button), or null for the whole vault. */
  focus: string | null;
  onOpenNote: (path: string) => void;
}

type SimNode = GraphNode & SimulationNodeDatum;
type SimLink = SimulationLinkDatum<SimNode>;
type Scope = 1 | 2 | "all";

const radius = (n: GraphNode) => 4 + Math.sqrt(n.links) * 2.2;
const categoryLabel = (c: string) => c || "Library root";
const LABEL_MAX = 28;
const shortName = (name: string) => (name.length > LABEL_MAX ? `${name.slice(0, LABEL_MAX - 1).trimEnd()}…` : name);

export function GraphView({ focus: initialFocus, onOpenNote }: Props) {
  const ui = useUI();
  const [data, setData] = useState<GraphData | null>(null);
  const [focus, setFocus] = useState(initialFocus);
  const [scope, setScope] = useState<Scope>(initialFocus ? 1 : "all");
  const [hidden, setHidden] = useState<Set<string>>(new Set());
  const [selected, setSelected] = useState<string | null>(initialFocus);
  const [hover, setHover] = useState<string | null>(null);
  const [view, setView] = useState({ x: 0, y: 0, k: 1 });
  const [, setFrame] = useState(0);

  const wrapRef = useRef<HTMLDivElement>(null);
  const svgRef = useRef<SVGSVGElement>(null);
  const simRef = useRef<Simulation<SimNode, SimLink> | null>(null);
  const nodesRef = useRef<SimNode[]>([]);
  const linksRef = useRef<SimLink[]>([]);
  const pointers = useRef(new Map<number, { x: number; y: number }>());
  const userMoved = useRef(false);
  /** Zoom level of the last automatic fit; labels for minor notes appear once zoomed well past it. */
  const fitK = useRef(1);

  useEffect(() => {
    setFocus(initialFocus);
    setSelected(initialFocus);
    setScope(initialFocus ? 1 : "all");
  }, [initialFocus]);

  useEffect(() => {
    api.graph().then(setData, (e) => ui.toast(e.message, "error"));
  }, []);

  const colors = useMemo(() => categoryColors(data?.nodes ?? []), [data]);
  const categories = useMemo(() => [...new Set((data?.nodes ?? []).map((n) => n.category))].sort(), [data]);

  const visible = useMemo<GraphData | null>(() => {
    if (!data) return null;
    const scoped = focus && scope !== "all" ? neighborhood(data, focus, scope) : data;
    const nodes = scoped.nodes.filter((n) => n.id === focus || !hidden.has(n.category));
    const ids = new Set(nodes.map((n) => n.id));
    return { nodes, edges: scoped.edges.filter((e) => ids.has(e.source) && ids.has(e.target)) };
  }, [data, focus, scope, hidden]);

  const size = () => {
    const r = wrapRef.current?.getBoundingClientRect();
    return { w: r?.width ?? 800, h: r?.height ?? 600 };
  };

  const fit = () => {
    const nodes = nodesRef.current;
    if (!nodes.length) return;
    const xs = nodes.map((n) => n.x ?? 0);
    const ys = nodes.map((n) => n.y ?? 0);
    const [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
    const { w, h } = size();
    const k = Math.min(2.2, Math.max(0.2, Math.min(w / (x1 - x0 + 120), h / (y1 - y0 + 120))));
    fitK.current = k;
    setView({ k, x: w / 2 - ((x0 + x1) / 2) * k, y: h / 2 - ((y0 + y1) / 2) * k });
  };

  // (Re)build the force layout whenever the visible graph changes, keeping known positions.
  useEffect(() => {
    if (!visible) return;
    const old = new Map(nodesRef.current.map((n) => [n.id, n]));
    const nodes: SimNode[] = visible.nodes.map((n) => {
      const prev = old.get(n.id);
      return { ...n, x: prev?.x, y: prev?.y, vx: prev?.vx, vy: prev?.vy };
    });
    const links: SimLink[] = visible.edges.map((e) => ({ source: e.source, target: e.target }));
    nodesRef.current = nodes;
    linksRef.current = links;
    simRef.current?.stop();
    const sim = forceSimulation<SimNode, SimLink>(nodes)
      .force("link", forceLink<SimNode, SimLink>(links).id((d) => d.id).distance(55).strength(0.5))
      .force("charge", forceManyBody().strength(-110))
      // Unlinked notes get stronger gravity so they don't drift off and shrink the fitted view.
      .force("x", forceX<SimNode>(0).strength((d) => (d.links ? 0.06 : 0.2)))
      .force("y", forceY<SimNode>(0).strength((d) => (d.links ? 0.06 : 0.2)))
      .force("collide", forceCollide<SimNode>((d) => radius(d) + 3))
      .stop();
    // Settle most of the layout before the first paint, then let it relax visibly.
    sim.tick(old.size ? 30 : 160);
    userMoved.current = false;
    fit();
    let raf = 0;
    sim
      .alpha(old.size ? 0.4 : 0.15)
      .on("tick", () => {
        cancelAnimationFrame(raf);
        raf = requestAnimationFrame(() => setFrame((f) => f + 1));
      })
      .on("end", () => !userMoved.current && fit())
      .restart();
    simRef.current = sim;
    return () => {
      sim.stop();
      cancelAnimationFrame(raf);
    };
  }, [visible]);

  // Wheel zoom around the cursor (non-passive so the page doesn't scroll).
  useEffect(() => {
    const svg = svgRef.current;
    if (!svg) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const r = svg.getBoundingClientRect();
      zoomAt(e.clientX - r.left, e.clientY - r.top, Math.exp(-e.deltaY * 0.0015));
    };
    svg.addEventListener("wheel", onWheel, { passive: false });
    return () => svg.removeEventListener("wheel", onWheel);
  });

  const zoomAt = (px: number, py: number, factor: number) => {
    userMoved.current = true;
    setView((v) => {
      const k = Math.min(6, Math.max(0.15, v.k * factor));
      const f = k / v.k;
      return { k, x: px - (px - v.x) * f, y: py - (py - v.y) * f };
    });
  };

  const onPointerDown = (e: ReactPointerEvent<SVGSVGElement>) => {
    if ((e.target as Element).closest("[data-node]")) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
  };

  const onPointerMove = (e: ReactPointerEvent<SVGSVGElement>) => {
    const ps = pointers.current;
    const prev = ps.get(e.pointerId);
    if (!prev) return;
    if (ps.size === 1) {
      userMoved.current = true;
      setView((v) => ({ ...v, x: v.x + e.clientX - prev.x, y: v.y + e.clientY - prev.y }));
    } else if (ps.size === 2) {
      const other = [...ps.entries()].find(([id]) => id !== e.pointerId)![1];
      const before = Math.hypot(prev.x - other.x, prev.y - other.y);
      const after = Math.hypot(e.clientX - other.x, e.clientY - other.y);
      const r = e.currentTarget.getBoundingClientRect();
      if (before > 0) zoomAt((e.clientX + other.x) / 2 - r.left, (e.clientY + other.y) / 2 - r.top, after / before);
    }
    ps.set(e.pointerId, { x: e.clientX, y: e.clientY });
  };

  const onPointerUp = (e: ReactPointerEvent<SVGSVGElement>) => {
    const p = pointers.current.get(e.pointerId);
    pointers.current.delete(e.pointerId);
    // A tap on the background (no drag) clears the selection.
    if (p && Math.hypot(p.x - e.clientX, p.y - e.clientY) < 3 && !(e.target as Element).closest("[data-node]")) {
      setSelected(null);
    }
  };

  const nodes = nodesRef.current;
  const links = linksRef.current;
  const active = hover ?? selected;
  const neighbors = useMemo(() => {
    if (!active || !visible) return null;
    const set = new Set([active]);
    for (const e of visible.edges) {
      if (e.source === active) set.add(e.target);
      if (e.target === active) set.add(e.source);
    }
    return set;
  }, [active, visible]);
  // Label only the best-connected notes (about 15%) until the user zooms in.
  const labeled = useMemo(() => {
    const all = visible?.nodes ?? [];
    const ranked = all.filter((n) => n.links > 0).sort((a, b) => b.links - a.links || a.name.localeCompare(b.name));
    return new Set(ranked.slice(0, Math.max(5, Math.ceil(all.length * 0.15))).map((n) => n.id));
  }, [visible]);
  const fill = (n: GraphNode) => {
    const slot = colors.get(n.category);
    return slot === undefined ? "var(--cat-other)" : `var(--cat-${slot + 1})`;
  };
  const selectedNode = data?.nodes.find((n) => n.id === selected) ?? null;
  const { k } = view;

  return (
    <div className="graph-page">
      <div className="graph-toolbar">
        <div className="graph-heading">
          <p className="eyebrow">Graph</p>
          <span className="graph-count">
            {visible ? `${visible.nodes.length} notes · ${visible.edges.length} links` : "Loading..."}
          </span>
        </div>
        {focus && (
          <div className="segmented graph-scope" role="tablist" aria-label="Scope">
            {(
              [
                [1, "Neighbours"],
                [2, "2 steps"],
                ["all", "Whole vault"],
              ] as const
            ).map(([s, label]) => (
              <button key={s} role="tab" aria-selected={scope === s} className={scope === s ? "on" : ""} onClick={() => setScope(s)}>
                {label}
              </button>
            ))}
          </div>
        )}
        <div className="graph-legend" aria-label="Categories (click to show or hide)">
          {categories.map((c) => {
            const slot = colors.get(c);
            return (
              <button
                key={c}
                className={`legend-chip ${hidden.has(c) ? "off" : ""}`}
                aria-pressed={!hidden.has(c)}
                onClick={() =>
                  setHidden((h) => {
                    const next = new Set(h);
                    next.has(c) ? next.delete(c) : next.add(c);
                    return next;
                  })
                }
              >
                <span className="swatch" style={{ background: slot === undefined ? "var(--cat-other)" : `var(--cat-${slot + 1})` }} />
                {categoryLabel(c)}
              </button>
            );
          })}
        </div>
      </div>

      <div className="graph-canvas" ref={wrapRef}>
        <svg
          ref={svgRef}
          role="img"
          aria-label="Graph of notes and their links"
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={onPointerUp}
          onPointerCancel={onPointerUp}
        >
          <g transform={`translate(${view.x} ${view.y}) scale(${k})`}>
            <g className="edges">
              {links.map((l, i) => {
                const s = l.source as SimNode;
                const t = l.target as SimNode;
                const on = neighbors ? neighbors.has(s.id) && neighbors.has(t.id) && (s.id === active || t.id === active) : false;
                return (
                  <line
                    key={i}
                    x1={s.x}
                    y1={s.y}
                    x2={t.x}
                    y2={t.y}
                    className={on ? "on" : neighbors ? "dim" : ""}
                    vectorEffect="non-scaling-stroke"
                  />
                );
              })}
            </g>
            <g className="nodes">
              {nodes.map((n) => {
                const r = radius(n);
                const dim = neighbors && !neighbors.has(n.id);
                const showLabel =
                  !dim && (labeled.has(n.id) || k >= fitK.current * 1.6 || neighbors?.has(n.id) || n.id === focus);
                return (
                  <g
                    key={n.id}
                    data-node
                    className={`node ${dim ? "dim" : ""} ${n.id === selected ? "selected" : ""} ${n.id === focus ? "focus" : ""}`}
                    transform={`translate(${n.x ?? 0} ${n.y ?? 0})`}
                    onPointerEnter={(e) => e.pointerType === "mouse" && setHover(n.id)}
                    onPointerLeave={() => setHover(null)}
                    onClick={() => setSelected(n.id)}
                    onDoubleClick={() => onOpenNote(n.id)}
                  >
                    <circle r={r + 8 / k} className="hit" />
                    <circle r={r} style={{ fill: fill(n) }} vectorEffect="non-scaling-stroke" />
                    {showLabel && (
                      <text y={r + 13 / k} style={{ fontSize: 12 / k }}>
                        {shortName(n.name)}
                      </text>
                    )}
                  </g>
                );
              })}
            </g>
          </g>
        </svg>

        <div className="graph-zoom">
          <button className="icon-btn" aria-label="Zoom in" onClick={() => zoomAt(size().w / 2, size().h / 2, 1.3)}>
            <Icon name="plus" />
          </button>
          <button className="icon-btn" aria-label="Zoom out" onClick={() => zoomAt(size().w / 2, size().h / 2, 1 / 1.3)}>
            <Icon name="minus" />
          </button>
          <button className="icon-btn" aria-label="Fit to screen" onClick={fit}>
            <Icon name="fit" />
          </button>
        </div>

        {selectedNode && (
          <div className="graph-card" role="status">
            <div className="graph-card-text">
              <span className="graph-card-name">{selectedNode.name}</span>
              <span className="graph-card-meta">
                <span className="swatch" style={{ background: fill(selectedNode) }} />
                {categoryLabel(selectedNode.category)} · {selectedNode.links} {selectedNode.links === 1 ? "link" : "links"}
              </span>
            </div>
            <div className="graph-card-actions">
              {selectedNode.id !== focus && (
                <button
                  className="btn ghost sm"
                  onClick={() => {
                    setFocus(selectedNode.id);
                    setScope(1);
                  }}
                >
                  Focus
                </button>
              )}
              <button className="btn primary sm" onClick={() => onOpenNote(selectedNode.id)}>
                Open
              </button>
            </div>
          </div>
        )}

        {visible && visible.nodes.length === 0 && <p className="graph-empty muted">No notes to show. Turn some categories back on.</p>}
      </div>

      <details className="table-view graph-list">
        <summary>List of notes shown ({visible?.nodes.length ?? 0})</summary>
        <table>
          <tbody>
            {[...(visible?.nodes ?? [])]
              .sort((a, b) => b.links - a.links || a.name.localeCompare(b.name))
              .map((n) => (
                <tr key={n.id}>
                  <td>
                    <button className="link" onClick={() => onOpenNote(n.id)}>
                      {n.name}
                    </button>
                  </td>
                  <td className="muted">{categoryLabel(n.category)}</td>
                  <td className="num">{n.links}</td>
                </tr>
              ))}
          </tbody>
        </table>
      </details>
    </div>
  );
}
