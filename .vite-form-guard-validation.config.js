import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

export default defineConfig({
  plugins: [react()],
  envDir: false,
  base: "/",
  define: {
    "import.meta.env.VITE_API_ROOT": JSON.stringify("https://example.invalid"),
  },
  build: {
    outDir: "C:\\Users\\Admin\\.copilot\\session-state\\9747c73b-96ac-47bd-89a3-f0c8f09135fc\\files\\form-guard-build",
    emptyOutDir: false,
  },
});
