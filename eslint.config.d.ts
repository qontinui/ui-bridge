/**
 * Type of `eslint.config.js`'s default export, for its TypeScript consumers
 * (the `redaction-surface.guard-reach` test reads the live config). Declared
 * beside the module rather than by `allowJs`: the config is ESLint's flat-config
 * array (`tseslint.config(...)` returns one).
 */
import type { Linter } from 'eslint';

declare const config: Linter.Config[];
export default config;
