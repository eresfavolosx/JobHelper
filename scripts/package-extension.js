import { readFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { zipSync } from 'fflate';

const source = new URL('../src/extension/', import.meta.url);
const output = new URL('../public/', import.meta.url);
const manifest = JSON.parse(readFileSync(new URL('manifest.json', source), 'utf8'));
const names = new Set(['manifest.json', 'popup.js', manifest.action.default_popup, ...Object.values(manifest.icons)]);
const entries = {};
for (const name of names) {
    if (!/^[a-zA-Z0-9_-]+[.](js|html|json|png)$/.test(name)) {
        throw new Error('Unexpected extension entry ' + name);
    }
    entries[name] = readFileSync(new URL(name, source));
}
mkdirSync(output, { recursive: true });
const zip = zipSync(entries, { level: 9, mtime: new Date(2000, 0, 1) });
writeFileSync(fileURLToPath(new URL('extension.zip', output)), zip);
console.log('Packaged', names.size, 'extension files');
