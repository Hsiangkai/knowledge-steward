import { describe, it, expect } from "vitest";
import { categoryColors, neighborhood, type GraphData } from "../web/src/graph.ts";

const g: GraphData = {
  nodes: [
    { id: "a", name: "a", category: "x", links: 1 },
    { id: "b", name: "b", category: "x", links: 2 },
    { id: "c", name: "c", category: "y", links: 2 },
    { id: "d", name: "d", category: "y", links: 1 },
    { id: "e", name: "e", category: "z", links: 0 },
  ],
  edges: [
    { source: "a", target: "b" },
    { source: "b", target: "c" },
    { source: "c", target: "d" },
  ],
};

describe("neighborhood", () => {
  it("returns the focus note and its neighbours up to a depth", () => {
    expect(neighborhood(g, "b", 1).nodes.map((n) => n.id)).toEqual(["a", "b", "c"]);
    expect(neighborhood(g, "b", 1).edges).toEqual([
      { source: "a", target: "b" },
      { source: "b", target: "c" },
    ]);
    expect(neighborhood(g, "b", 2).nodes.map((n) => n.id)).toEqual(["a", "b", "c", "d"]);
    expect(neighborhood(g, "e", 1).nodes.map((n) => n.id)).toEqual(["e"]);
  });
});

describe("categoryColors", () => {
  it("gives the three largest categories a color slot and the rest none", () => {
    const nodes = [
      ...["p", "p", "p", "p"].map((c, i) => ({ id: `p${i}`, name: "", category: c, links: 0 })),
      ...["q", "q", "q"].map((c, i) => ({ id: `q${i}`, name: "", category: c, links: 0 })),
      ...["r", "r"].map((c, i) => ({ id: `r${i}`, name: "", category: c, links: 0 })),
      { id: "s0", name: "", category: "s", links: 0 },
      { id: "t0", name: "", category: "", links: 0 },
    ];
    const colors = categoryColors(nodes);
    expect([...colors.entries()]).toEqual([
      ["p", 0],
      ["q", 1],
      ["r", 2],
    ]);
  });

  it("breaks ties by name so colors are stable", () => {
    const nodes = ["b", "a"].map((c) => ({ id: c, name: c, category: c, links: 0 }));
    expect([...categoryColors(nodes).keys()]).toEqual(["a", "b"]);
  });
});
