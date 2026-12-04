import js from "@eslint/js";
import convex from "@convex-dev/eslint-plugin";
import tseslint from "typescript-eslint";

export default tseslint.config(
  { ignores: ["convex/_generated/**"] },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  ...convex.configs.recommended,
  {
    files: ["convex/**/*.ts"],
    rules: {
      // Every public function must go through an auth-checking builder.
      "no-restricted-imports": [
        "error",
        {
          patterns: [
            {
              group: ["**/_generated/server"],
              importNames: ["query", "mutation", "action"],
              message:
                "Use userQuery / userMutation / userAction from ./lib/functions so auth is always checked. Use internal* for backend-only functions.",
            },
          ],
        },
      ],
    },
  },
  {
    // The single place allowed to wrap the raw builders.
    files: ["convex/lib/functions.ts"],
    rules: { "no-restricted-imports": "off" },
  },
  {
    files: ["convex/**/*.test.ts"],
    rules: { "@convex-dev/no-process-env": "off" },
  },
);
