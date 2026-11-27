import { copyFileSync, mkdirSync, rmSync } from 'node:fs';
import { build } from 'esbuild';

const OUTPUT_DIRECTORY = 'dist/frontend';

mkdirSync(OUTPUT_DIRECTORY, { recursive: true });
await build({
  entryPoints: ['src/frontend/app-entry.js'],
  outfile: `${OUTPUT_DIRECTORY}/app.js`,
  bundle: true,
  minify: true,
  format: 'esm',
  target: 'es2022',
  loader: { '.css': 'text' },
  legalComments: 'none',
  logLevel: 'info',
});
copyFileSync('src/frontend/static/index.html', `${OUTPUT_DIRECTORY}/index.html`);
rmSync(`${OUTPUT_DIRECTORY}/node-directory.json`, { force: true });
