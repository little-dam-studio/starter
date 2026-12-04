import js from "@eslint/js";
import reactHooks from "eslint-plugin-react-hooks";
import tseslint from "typescript-eslint";

export default tseslint.config(
  { ignores: ["dist/**"] },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  reactHooks.configs.flat.recommended,
  {
    files: ["src/**/*.{ts,tsx}"],
    rules: {
      // Rendering raw HTML from user data is the main XSS hole in React apps.
      "no-restricted-syntax": [
        "error",
        {
          selector: "JSXAttribute[name.name='dangerouslySetInnerHTML']",
          message: "Don't render raw HTML. If you must, sanitize it with DOMPurify first.",
        },
      ],
      // Don't read import.meta.env directly. Go through src/env.ts.
      "no-restricted-properties": [
        "error",
        { object: "import", property: "meta", message: "Use src/env.ts." },
      ],
    },
  },
  {
    files: ["src/env.ts"],
    rules: { "no-restricted-properties": "off" },
  },
);
