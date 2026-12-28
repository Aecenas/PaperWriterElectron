import js from "@eslint/js";
import globals from "globals";

export default [
  {
    ignores: [
      "**/node_modules/**", "**/dist/**", "apps/release/**", "tmp/**", "output/**",
      "apps/writer/electron/preload.cjs",
      "apps/writer/frontend/src/app-shell/help-topics.generated.js",
    ],
  },
  {
    files: ["apps/writer/**/*.{js,jsx,cjs,mjs}", "scripts/**/*.{js,mjs,cjs}"],
    languageOptions: { ecmaVersion: "latest", parserOptions: { ecmaFeatures: { jsx: true } } },
    rules: {
      ...js.configs.recommended.rules,
      "no-unused-vars": ["error", {
        args: "after-used", argsIgnorePattern: "^_", caughtErrorsIgnorePattern: "^_",
        ignoreRestSiblings: true,
      }],
      "no-duplicate-imports": "error",
      // Input sanitizers explicitly match escaped C0 ranges, including NUL.
      "no-control-regex": "off",
    },
  },
  {
    files: ["apps/writer/frontend/src/**/*.{js,jsx}", "apps/writer/frontend/tests/**/*.js"],
    languageOptions: { globals: globals.browser },
  },
  {
    files: ["apps/writer/frontend/src/**/*.test.js", "apps/writer/frontend/tests/**/*.js",
      "apps/writer/frontend/*.js", "**/*.{mjs,cjs}"],
    languageOptions: { globals: globals.node },
  },
  {
    // Playwright serializes page.evaluate callbacks into the renderer.
    files: ["apps/writer/frontend/scripts/*smoke.mjs", "scripts/baseline/{desktop,renderer}.cjs"],
    languageOptions: { globals: {
      document: "readonly", window: "readonly", KeyboardEvent: "readonly", requestAnimationFrame: "readonly",
    } },
  },
  {
    files: ["apps/writer/frontend/src/**/*.worker.js"],
    languageOptions: { globals: globals.worker },
  },
];
