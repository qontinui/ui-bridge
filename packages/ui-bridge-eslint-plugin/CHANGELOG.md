<!-- Written by scripts/release.mjs from .changeset fragments; do not edit by hand. -->

## 0.2.1

- Take `@typescript-eslint/utils` as a caret range (`^8.75.0`) instead of the exact `8.59.2` pin. The pin forced every consumer to install the plugin's own `@typescript-eslint/typescript-estree` 8.59.2, which depends on a minimatch 10 inside both GHSA-c859-jr93-m5j4 and GHSA-g3hv-75wg-m249; a consumer's own typescript-eslint bump could not dedupe it. The published bundle inlines utils and never runs minimatch, so this is install footprint and audit signal, not a runtime fix. The `eslint` peer range is tightened to `^8.57.0 || ^9.0.0 || ^10.0.0`, the floor typescript-eslint 8 itself requires. (9df4e22940ca)
