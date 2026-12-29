// Separate web server (port 5199) and cache, so the usual one on 5173 is untouched.
import path from "node:path";
import { tmpdir } from "node:os";
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
export default defineConfig({
  root: path.resolve(import.meta.dirname, "../../.."), envDir: tmpdir(), cacheDir: path.join(tmpdir(), "sales-report-vite"), plugins: [react()],
  define: { "import.meta.env.VITE_API_ROOT": JSON.stringify("http://127.0.0.1:5055") },
  server: { host: "127.0.0.1", port: 5199, strictPort: true, open: false, hmr: false, watch: { ignored: ["**/.local-security-mongo/**", "**/output/**", "**/docs/**", "**/backend/**"] } },
});
