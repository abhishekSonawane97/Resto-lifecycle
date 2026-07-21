/**
 * One-shot generator for the three app shells (0.1).
 * They are structurally identical; only name, title and port differ.
 * Safe to re-run: it overwrites the shells and nothing else.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as prettier from 'prettier';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');

// Generated files must satisfy `pnpm format:check` on a fresh scaffold,
// otherwise the 0.1 gate fails for a reason that has nothing to do with code.
const prettierConfig = await prettier.resolveConfig(join(root, '.prettierrc.json'));

const apps = [
  { dir: 'customer', name: '@resto/customer', title: 'Order', port: 5173 },
  { dir: 'staff', name: '@resto/staff', title: 'Staff', port: 5174 },
  { dir: 'admin', name: '@resto/admin', title: 'Admin', port: 5175 },
];

const write = async (p, s) => {
  mkdirSync(dirname(p), { recursive: true });
  writeFileSync(p, await prettier.format(s, { ...prettierConfig, filepath: p }));
};

for (const app of apps) {
  const base = join(root, 'apps', app.dir);

  await write(
    join(base, 'package.json'),
    JSON.stringify(
      {
        name: app.name,
        version: '0.0.0',
        private: true,
        type: 'module',
        scripts: {
          dev: `vite --port ${app.port}`,
          build: 'vite build',
          preview: `vite preview --port ${app.port}`,
          typecheck: 'tsc --build',
        },
        dependencies: {
          '@resto/shared': 'workspace:*',
          react: '^19.0.0',
          'react-dom': '^19.0.0',
        },
      },
      null,
      2,
    ) + '\n',
  );

  // App sources and the Vite config are different programs: one targets the
  // browser, the other Node. Splitting them keeps rootDir honest for both.
  await write(
    join(base, 'tsconfig.json'),
    JSON.stringify(
      {
        extends: '../../tsconfig.base.json',
        compilerOptions: {
          rootDir: './src',
          outDir: './dist-types',
          tsBuildInfoFile: './dist-types/.tsbuildinfo',
        },
        include: ['src/**/*'],
        references: [{ path: '../../packages/shared' }],
      },
      null,
      2,
    ) + '\n',
  );

  await write(
    join(base, 'tsconfig.node.json'),
    JSON.stringify(
      {
        extends: '../../tsconfig.base.json',
        compilerOptions: {
          rootDir: '.',
          outDir: './dist-types/node',
          tsBuildInfoFile: './dist-types/node/.tsbuildinfo',
          lib: ['ES2022'],
          types: ['node'],
        },
        include: ['vite.config.ts'],
      },
      null,
      2,
    ) + '\n',
  );

  await write(
    join(base, 'vite.config.ts'),
    `import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

export default defineConfig({
  plugins: [react()],
  server: { port: ${app.port} },
  build: { outDir: 'dist', sourcemap: true },
});
`,
  );

  await write(
    join(base, 'index.html'),
    `<!doctype html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>${app.title}</title>
  </head>
  <body>
    <div id="root"></div>
    <script type="module" src="/src/main.tsx"></script>
  </body>
</html>
`,
  );

  await write(
    join(base, 'src/main.tsx'),
    `import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App.js';

const container = document.getElementById('root');
if (!container) {
  throw new Error('root element missing');
}

createRoot(container).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
`,
  );

  await write(
    join(base, 'src/App.tsx'),
    `import { formatINR, paise } from '@resto/shared';

/** Placeholder shell. Phase 0.1 proves the toolchain, not the product. */
export function App() {
  return (
    <main>
      <h1>${app.title}</h1>
      <p>Scaffold only — see IMPLEMENTATION-PLAN.md.</p>
      <p>Shared package linked: {formatINR(paise(45050))}</p>
    </main>
  );
}
`,
  );
}

console.log(`scaffolded ${apps.length} apps`);
