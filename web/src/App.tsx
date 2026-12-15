import { useCallback, useEffect, useRef, useState } from "react";
import { api, type Account, type Mode, type TreeNode } from "./api.ts";
import { Sidebar } from "./Sidebar.tsx";
import { NoteView } from "./NoteView.tsx";
import { Home } from "./Home.tsx";
import { ClaudePanel } from "./ClaudePanel.tsx";
import { Review } from "./Review.tsx";
import { Tags } from "./Tags.tsx";
import { Stats } from "./Stats.tsx";
import { GraphView } from "./GraphView.tsx";
import { Lightbox } from "./Lightbox.tsx";
import { Settings } from "./Settings.tsx";
import { Login } from "./Login.tsx";
import { AssistantProvider, useAssistant } from "./assistant.tsx";
import { Icon } from "./icons.tsx";
import { UIProvider, useUI } from "./ui.tsx";
import { folderPaths, promptSuggestions } from "./notes.ts";
import { sharePrompt } from "./share.ts";
import { isPlainClick, noteFromUrl, noteHref } from "./links.ts";

/** Which pane is shown on narrow screens; wide screens show all panes at once. */
type View = "library" | "note" | "claude";

export function App() {
  // With AUTH=token, show the sign-in screen until this browser has a session.
  const [account, setAccount] = useState<Account | null>(null);
  const check = useCallback(() => {
    api.me().then(setAccount, () => setAccount(null));
  }, []);
  useEffect(() => {
    check();
    const onExpired = () => setAccount((a) => (a?.auth === "token" ? { ...a, authenticated: false } : a));
    window.addEventListener("ks:auth-expired", onExpired);
    return () => window.removeEventListener("ks:auth-expired", onExpired);
  }, [check]);

  if (account && !account.authenticated) return <Login onSignedIn={check} />;
  return (
    <UIProvider>
      <AssistantProvider>
        <Shell />
      </AssistantProvider>
    </UIProvider>
  );
}

function Shell() {
  const ui = useUI();
  const assistant = useAssistant();
  const [tree, setTree] = useState<TreeNode | null>(null);
  const [category, setCategory] = useState("");
  const [notePath, setNotePath] = useState<string | null>(null);
  const [noteVersion, setNoteVersion] = useState(0);
  /** Bumped on any change in the vault (e.g. so backlinks refresh). */
  const [vaultVersion, setVaultVersion] = useState(0);
  const [view, setView] = useState<View>("note");
  const [claudeOpen, setClaudeOpen] = useState(() => window.matchMedia("(min-width: 1280px)").matches);
  const [mode, setMode] = useState<Mode>("ask");
  const [prefill, setPrefill] = useState<{ prompt: string; attachments: string[] } | null>(null);
  /** What the main pane shows: the open note (or Home), or the review session. */
  const [page, setPage] = useState<"main" | "review" | "tags" | "stats" | "graph" | "settings">("main");
  const [graphFocus, setGraphFocus] = useState<string | null>(null);
  const [tag, setTag] = useState<string | null>(null);
  const [due, setDue] = useState(0);
  // Category being reviewed; remembered in this browser (a per-viewer convenience).
  const [reviewCategory, setReviewCategory] = useState(() => {
    try {
      return localStorage.getItem("ks:review-category") ?? "";
    } catch {
      return "";
    }
  });
  const chooseReviewCategory = (c: string) => {
    setReviewCategory(c);
    try {
      localStorage.setItem("ks:review-category", c);
    } catch {
      // storage unavailable (private mode); the choice just isn't remembered
    }
  };
  const [account, setAccount] = useState<Account | null>(null);
  const [authExpired, setAuthExpired] = useState(false);

  useEffect(() => {
    api.me().then(setAccount, () => {});
    // Token sessions are handled by the sign-in screen; other auth (Cloudflare Access) needs a reload.
    const onExpired = () => setAuthExpired((was) => was || account?.auth !== "token");
    window.addEventListener("ks:auth-expired", onExpired);
    return () => window.removeEventListener("ks:auth-expired", onExpired);
  }, []);

  const refreshDue = useCallback(() => {
    api.queue().then((q) => setDue(q.counts.due), () => {});
  }, []);

  // Keep the due badge current: on load, when the tab regains focus, and every few minutes.
  useEffect(() => {
    refreshDue();
    const t = setInterval(refreshDue, 5 * 60_000);
    const onVisible = () => document.visibilityState === "visible" && refreshDue();
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      clearInterval(t);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [refreshDue]);

  const refreshTree = useCallback(() => {
    api.tree().then(setTree, (e) => ui.toast(String(e.message ?? e), "error"));
  }, [ui]);

  useEffect(refreshTree, [refreshTree]);

  // Live reload: the server watches the vault and pushes changed paths.
  const notePathRef = useRef(notePath);
  notePathRef.current = notePath;
  useEffect(() => {
    const es = new EventSource(api.eventsUrl);
    es.onmessage = (msg) => {
      const e = JSON.parse(msg.data) as { type: string; paths: string[] };
      if (e.type !== "vault-change") return;
      refreshTree();
      setVaultVersion((v) => v + 1);
      if (notePathRef.current && e.paths.includes(notePathRef.current)) setNoteVersion((v) => v + 1);
    };
    return () => es.close();
  }, [refreshTree]);

  const openNote = (path: string) => {
    setPage("main");
    setNotePath(path);
    setCategory(path.split("/").slice(0, -1).join("/"));
    setView("note");
  };

  // The open note lives in the address bar (?note=), so Back/Forward, bookmarks and new tabs work.
  // A new history entry is added only when the address actually changes.
  const urlReady = useRef(false);
  useEffect(() => {
    if (!urlReady.current) return; // wait until a ?note= in the first address has been read
    const want = notePath ? noteHref(window.location.pathname, notePath) : window.location.pathname;
    if (`${window.location.pathname}${window.location.search}` !== want) window.history.pushState(null, "", want);
  }, [notePath]);

  const openLinkTarget = useCallback(
    async (target: string, fromAddress = false) => {
      try {
        const { path } = await api.resolve(target);
        if (path) {
          // A link names a note; the address shows its full path (without adding history).
          if (fromAddress) window.history.replaceState(null, "", noteHref(window.location.pathname, path));
          return openNote(path);
        }
        ui.toast(`No note named "${target}" yet. Ask ${assistant.name} to create it.`);
      } catch (e: any) {
        ui.toast(e.message, "error");
      }
    },
    [assistant.name],
  );

  useEffect(() => {
    // Opened at ?note=… (a bookmark, a new tab, or Back/Forward).
    const fromUrl = () => {
      const target = noteFromUrl(window.location.search);
      if (target) return openLinkTarget(target, true);
      setNotePath(null);
    };
    if (!urlReady.current) {
      const first = noteFromUrl(window.location.search);
      (first ? openLinkTarget(first, true) : Promise.resolve()).finally(() => (urlReady.current = true));
    }
    window.addEventListener("popstate", fromUrl);
    // Note links anywhere (notes, chat answers, flashcards, review) open in place on a plain click.
    const onClick = (e: MouseEvent) => {
      const a = (e.target as Element | null)?.closest?.("a.wikilink") as HTMLAnchorElement | null;
      if (!a || e.defaultPrevented || !isPlainClick(e)) return;
      e.preventDefault();
      openLinkTarget(a.dataset.target!);
    };
    document.addEventListener("click", onClick);
    return () => {
      window.removeEventListener("popstate", fromUrl);
      document.removeEventListener("click", onClick);
    };
  }, [openLinkTarget]);

  const openTag = (t: string | null) => {
    setTag(t);
    setPage("tags");
    setView("note");
  };

  const openGraph = (focus: string | null) => {
    setGraphFocus(focus);
    setPage("graph");
    setView("note");
  };

  const openSettings = () => {
    setPage("settings");
    setView("note");
  };

  const openReview = (category?: string) => {
    if (category !== undefined) chooseReviewCategory(category);
    setPage("review");
    setView("note");
  };

  const browseCategory = (path: string) => {
    setCategory(path);
    setView("library");
  };

  const openClaude = (m?: Mode) => {
    if (m) setMode(m);
    setClaudeOpen(true);
    setView("claude");
  };

  // Opened from the system Share menu (?share=) or a review reminder (?review=1).
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const shareId = params.get("share");
    const review = params.has("review");
    if (!shareId && !review) return;
    params.delete("share");
    params.delete("review");
    window.history.replaceState(null, "", `${window.location.pathname}${params.size ? `?${params}` : ""}`);
    if (review) openReview();
    if (!shareId) return;
    api.share(shareId).then(
      (shared) => {
        if (shared.skipped?.length) ui.toast(`Skipped unsupported files: ${shared.skipped.join(", ")}`, "error");
        setPrefill({ prompt: sharePrompt(shared), attachments: shared.attachments });
        openClaude("create");
      },
      (e) => ui.toast(e.message, "error"),
    );
  }, []);

  const onClaudeChanged = (files: string[], opened: boolean) => {
    refreshTree();
    if (notePath && files.includes(notePath)) setNoteVersion((v) => v + 1);
    else if (opened && files.length) {
      setNotePath(files[0]);
      setCategory(files[0].split("/").slice(0, -1).join("/"));
    }
  };

  return (
    <div className={`app view-${view} ${claudeOpen ? "claude-open" : ""}`}>
      <Sidebar
        tree={tree}
        category={category}
        notePath={notePath}
        onSelectCategory={setCategory}
        onOpenNote={openNote}
        onChanged={refreshTree}
        onHome={() => {
          setNotePath(null);
          setPage("main");
          setView("note");
        }}
        onCategoryChanged={(from, to) => {
          const relocate = (p: string) => (p === from || p.startsWith(`${from}/`) ? (to === null ? null : to + p.slice(from.length)) : p);
          if (notePath) setNotePath(relocate(notePath));
          setCategory((c) => relocate(c) ?? "");
          chooseReviewCategory(relocate(reviewCategory) ?? "");
          refreshDue();
        }}
        due={due}
        reviewing={page === "review"}
        onReview={() => openReview()}
        onReviewCategory={(c) => openReview(c)}
        browsingTags={page === "tags"}
        onTags={() => openTag(null)}
        viewingGraph={page === "graph"}
        onGraph={() => openGraph(null)}
        viewingSettings={page === "settings"}
        onSettings={openSettings}
        viewingStats={page === "stats"}
        onStats={() => {
          setPage("stats");
          setView("note");
        }}
        account={account}
      />

      <main className="pane main-pane">
        <header className="topbar">
          {(notePath || page !== "main") && (
            <button className="icon-btn only-narrow" aria-label="Back to library" onClick={() => setView("library")}>
              <Icon name="back" />
            </button>
          )}
          <div className="topbar-spacer" />
          <button
            className={`btn ghost claude-toggle only-wide ${claudeOpen ? "on" : ""}`}
            onClick={() => setClaudeOpen((o) => !o)}
            aria-pressed={claudeOpen}
          >
            <Icon name="spark" /> {assistant.name}
          </button>
        </header>
        {page === "review" ? (
          <Review
            onOpenNote={openNote}
            onProgress={refreshDue}
            onOpenSettings={openSettings}
            category={reviewCategory}
            onCategoryChange={chooseReviewCategory}
          />
        ) : page === "settings" ? (
          <Settings
            onSaved={() => {
              refreshDue();
              assistant.reload();
            }}
          />
        ) : page === "graph" ? (
          <GraphView focus={graphFocus} onOpenNote={openNote} />
        ) : page === "stats" ? (
          <Stats onOpenNote={openNote} onOpenCategory={browseCategory} />
        ) : page === "tags" ? (
          <Tags tag={tag} onOpenTag={openTag} onOpenNote={openNote} />
        ) : notePath ? (
          <NoteView
            key={notePath}
            path={notePath}
            version={noteVersion}
            vaultVersion={vaultVersion}
            onOpenNote={openNote}
            onOpenCategory={browseCategory}
            onSaved={refreshTree}
            onDeleted={() => {
              setNotePath(null);
              refreshTree();
            }}
            onExpand={() => openClaude("expand")}
            onCardsChanged={refreshDue}
            onOpenTag={openTag}
            onOpenGraph={() => openGraph(notePath)}
            folders={tree ? folderPaths(tree) : []}
            onMoved={(to) => {
              openNote(to);
              refreshTree();
            }}
          />
        ) : (
          <Home
            tree={tree}
            onOpenCategory={browseCategory}
            onAsk={() => openClaude("ask")}
            onCreate={() => openClaude("create")}
            due={due}
            onReview={() => openReview()}
          />
        )}
      </main>

      <ClaudePanel
        category={category}
        folders={tree ? folderPaths(tree) : []}
        suggestions={promptSuggestions(tree)}
        prefill={prefill}
        onPrefillUsed={() => setPrefill(null)}
        notePath={notePath}
        mode={mode}
        onModeChange={setMode}
        onChanged={onClaudeChanged}
        onOpenNote={openNote}
        onClose={() => {
          setClaudeOpen(false);
          setView("note");
        }}
      />

      <Lightbox />

      {authExpired && (
        <div className="session-banner" role="alert">
          <span>Your session has ended.</span>
          <button className="btn primary sm" onClick={() => window.location.reload()}>
            Log in
          </button>
        </div>
      )}

      <nav className="tabbar" aria-label="Sections">
        {(
          [
            ["library", "library", "Library", () => setView("library")],
            ["note", "book", notePath ? "Note" : "Home", () => (setPage("main"), setView("note"))],
            ["review", "cards", "Review", () => openReview()],
            ["claude", "spark", assistant.short, () => setView("claude")],
          ] as const
        ).map(([tab, icon, label, go]) => {
          const active = tab === "review" ? view === "note" && page === "review" : tab === "note" ? view === "note" && page !== "review" : view === tab;
          return (
            <button key={tab} className={active ? "on" : ""} onClick={go} aria-current={active}>
              <span className="tab-icon">
                <Icon name={icon} size={22} />
                {tab === "review" && due > 0 && <span className="badge">{due > 99 ? "99+" : due}</span>}
              </span>
              <span>{label}</span>
            </button>
          );
        })}
      </nav>
    </div>
  );
}
