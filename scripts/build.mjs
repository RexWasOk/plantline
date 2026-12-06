// Bundles the Node applications (and the workspace packages they import) with esbuild.
// Output:  dist/api (+ dist/web, dist/migrations)   the web app and API, one process
//          dist/erp-mock                            the stand-in ERP
//          dist/functions                           a ready-to-zip Azure Functions app
import { cp, readFile, rm, writeFile } from 'node:fs/promises';
import { build } from 'esbuild';

const common = {
  bundle: true,
  platform: 'node',
  target: 'node22',
  format: 'esm',
  sourcemap: true,
  logLevel: 'info',
  // Bundled CommonJS dependencies call require(); provide it in ESM output.
  banner: {
    js: "import { createRequire } from 'node:module'; const require = createRequire(import.meta.url);",
  },
  external: ['pg-native', '@azure/functions-core'],
};

await rm('dist', { recursive: true, force: true });

await build({
  ...common,
  entryPoints: {
    'api/server': 'apps/api/src/server.ts',
    'api/migrate': 'packages/core/src/db/migrate.cli.ts',
    'api/seed': 'packages/core/src/db/seed.cli.ts',
    'api/create-admin': 'packages/core/src/db/admin.cli.ts',
    'erp-mock/server': 'apps/erp-mock/src/server.ts',
  },
  outdir: 'dist',
});
await build({
  ...common,
  entryPoints: ['apps/functions/src/index.ts'],
  outdir: 'dist/functions',
});

// Migrations are read from disk at runtime.
await cp('packages/core/migrations', 'dist/migrations', { recursive: true });
await cp('apps/web/dist', 'dist/web', { recursive: true });
await writeFile('dist/package.json', JSON.stringify({ type: 'module' }));
await cp('apps/functions/host.json', 'dist/functions/host.json');
const { version } = JSON.parse(await readFile('apps/functions/package.json', 'utf8'));
await writeFile(
  'dist/functions/package.json',
  JSON.stringify({ name: 'plantline-functions', version, type: 'module', main: 'index.js' }),
);
