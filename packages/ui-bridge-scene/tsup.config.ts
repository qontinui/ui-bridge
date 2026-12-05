import { defineConfig } from 'tsup';

const EXTERNAL = [
  'react',
  'react/jsx-runtime',
  'react-dom',
  'three',
  '@react-three/fiber',
  '@qontinui/ui-bridge',
  '@qontinui/ui-bridge/server/handlers',
];

export default defineConfig({
  entry: {
    index: 'src/index.ts',
    // The dev-only time control. Never re-exported from the main entry, so a
    // consumer that imports only `.` carries none of its code (plan D4).
    'dev/index': 'src/dev/index.ts',
  },
  format: ['cjs', 'esm'],
  // Declarations come from `tsc -p tsconfig.build.json` in the build script,
  // the convention ui-bridge-headless and ui-bridge-wrapper follow.
  dts: false,
  // Code splitting, so `.` and `./dev` share ONE copy of the scene runtime
  // table: the time control finds a scene that `<SceneBridge>` mounted.
  splitting: true,
  sourcemap: true,
  clean: true,
  treeshake: true,
  outExtension({ format }) {
    return { js: format === 'cjs' ? '.cjs' : '.js' };
  },
  external: EXTERNAL,
});
