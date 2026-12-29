import js from "@eslint/js";
import globals from "globals";

export default [
  {
    ignores: [
      "node_modules/**",
      ".wrangler/**",
      "dist/**",
      "coverage/**",
      "public/workspace-runtime/**",
    ],
  },
  js.configs.recommended,
  {
    files: ["**/*.{js,mjs}"],
    languageOptions: { ecmaVersion: "latest", sourceType: "module" },
    rules: {
      "no-unused-vars": ["error", { caughtErrors: "none" }],
    },
  },
  { files: ["src/**/*.mjs"], languageOptions: { globals: globals.serviceworker } },
  { files: ["public/**/*.{js,mjs}"], languageOptions: { globals: globals.browser } },
  {
    files: ["scripts/**/*.mjs", "tests/**/*.mjs", "eslint.config.js"],
    languageOptions: { globals: globals.node },
  },
];
