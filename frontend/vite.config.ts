/*
 * vite.config.ts — Vite configuration for the BP Dragonfly Garden frontend.
 *
 * I created this file to set up the development server, proxy health and API endpoints,
 * and enable the componentTagger plugin for automatic component documentation.
 * The configuration uses a dynamic host (`::`) for IPv6 compatibility and runs on
 * port 3000. Proxies forward UI requests to the backend server (port 5000) for
 * menu, orders, tables, payments, and management routes.
 */
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react-swc";
import path from "path";
import { componentTagger } from "lovable-tagger";

// https://vitejs.dev/config/
export default defineConfig(({ mode }) => ({
  server: {
    host: "0.0.0.0",
    port: 3000,
    strictPort: true,
    hmr: {
      overlay: false,
    },
    headers: {
      'Cache-Control': 'no-cache, no-store, must-revalidate',
      'Pragma': 'no-cache',
      'Expires': '0'
    },
    proxy: {
      '/menu': 'http://127.0.0.1:5000',
      '/orders': 'http://127.0.0.1:5000',
      '/tables': 'http://127.0.0.1:5000',
      '/payments': 'http://127.0.0.1:5000',
      '/management': 'http://127.0.0.1:5000',
      '/diagnostics': 'http://127.0.0.1:5000',
      '/health': 'http://127.0.0.1:5000',
      '/menu-images': 'http://127.0.0.1:5000'
    }
  },
  plugins: [
    react(),
    mode === "development" && componentTagger(),
  ].filter(Boolean),
  build: {
    target: ["chrome105", "edge105", "firefox121", "safari15.4"],
  },
  resolve: {
    alias: {
      "@": path.resolve(__dirname, "./src"),
    },
    dedupe: ["react", "react-dom", "react/jsx-runtime", "react/jsx-dev-runtime", "@tanstack/react-query", "@tanstack/query-core"],
  },
}));
