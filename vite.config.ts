import { defineConfig, loadEnv } from "vite";
import react from "@vitejs/plugin-react";

// BASE_PATH (e.g. "/knowledge") must match the server's. It comes from the environment or the same
// .env files the server reads, which live in the project root (not in web/).
export default defineConfig(({ mode }) => {
  const env = { ...loadEnv(mode, process.cwd(), ""), ...process.env };
  const base = `${(env.BASE_PATH ?? "").replace(/^\/*/, "/").replace(/\/+$/, "")}/`;
  return {
    root: "web",
    envDir: process.cwd(),
    base,
    plugins: [react()],
    build: { outDir: "../dist", emptyOutDir: true },
    server: {
      host: "127.0.0.1",
      // The API, plus the Share-menu target (POST /share), live on the server.
      proxy: Object.fromEntries(["/api", "/share"].map((p) => [p, env.API_TARGET ?? "http://127.0.0.1:3141"])),
    },
  };
});
