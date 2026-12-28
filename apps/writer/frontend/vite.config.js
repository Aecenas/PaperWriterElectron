import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { emojiDatasetPlugin } from "./scripts/emoji-datasets.js";

export default defineConfig({
  base: "./",
  plugins: [react(), emojiDatasetPlugin()],
  worker: {
    format: "es",
  },
  build: {
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (id.includes("node_modules/@tiptap") || id.includes("node_modules/prosemirror")) {
            return "editor";
          }
          if (id.includes("node_modules/lucide-react")) {
            return "icons";
          }
          if (id.includes("node_modules/react") || id.includes("node_modules/react-dom")) {
            return "react";
          }
          return undefined;
        },
      },
    },
  },
  server: {
    host: "127.0.0.1",
    port: 5174,
  },
});
