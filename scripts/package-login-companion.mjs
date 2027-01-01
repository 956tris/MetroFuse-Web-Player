import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { zipSync } from 'fflate';

const source = new URL('../extension/', import.meta.url);
const output = new URL('../public/extensions/', import.meta.url);
const names = ['README.md', 'background.js', 'content.js', 'manifest.json', 'popup.html'];
const files = Object.fromEntries(
  names.map((name) => [name, new Uint8Array(readFileSync(new URL(name, source)))]),
);

// ZIP stores a DOS wall-clock timestamp. Use the same local date in every build.
const archive = zipSync(files, { mtime: new Date(2000, 0, 1), level: 6 });
mkdirSync(output, { recursive: true });
writeFileSync(new URL('metrofuse-login-companion.zip', output), archive);
