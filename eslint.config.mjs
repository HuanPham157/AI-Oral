import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";

const eslintConfig = defineConfig([
  ...nextVitals,
  ...nextTs,
  // Override default ignores of eslint-config-next.
  globalIgnores([
    // Default ignores of eslint-config-next:
    ".next/**",
    "**/.next/**",
    "IE104_Nhom3/**",
    "out/**",
    "build/**",
    "backend/dist/**",
    "**/.venv/**",
    "**/.pytest_cache/**",
    "public/mediapipe/wasm/**",
    "sourceAddon/**",
    "next-env.d.ts",
  ]),
]);

export default eslintConfig;
