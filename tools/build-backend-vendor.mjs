import { build } from 'esbuild';

// esptool-js loads JSON files in a way that Node refuses in a plain module. One bundled file avoids that.
await build({
  entryPoints: ['node_modules/esptool-js/lib/index.js'],
  outfile: 'dist/backend/esptool.js',
  bundle: true,
  format: 'esm',
  platform: 'node',
  target: 'node20',
  legalComments: 'none',
  logLevel: 'info',
});
