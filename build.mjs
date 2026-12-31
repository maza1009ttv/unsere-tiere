import { build } from 'esbuild';
import { cp, mkdir, rm } from 'node:fs/promises';
await rm('www', { recursive: true, force: true }); await mkdir('www');
await build({ entryPoints: ['src/fire.js'], bundle: true, minify: true, format: 'iife', target: 'es2022', outfile: 'www/fire.js', legalComments: 'eof' });
await cp('src/index.html', 'www/index.html');
await cp('node_modules/@fontsource-variable/hanken-grotesk/files/hanken-grotesk-latin-wght-normal.woff2', 'www/schrift.woff2');
