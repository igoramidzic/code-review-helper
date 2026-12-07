#!/usr/bin/env node
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const entry = join(dirname(fileURLToPath(import.meta.url)), '..', 'dist', 'cli.js');
if (!existsSync(entry)) {
  console.error('crh: build output not found. Run "npm install && npm run build" in the code-review-helper checkout first.');
  process.exit(1);
}
await import(pathToFileURL(entry).href);
