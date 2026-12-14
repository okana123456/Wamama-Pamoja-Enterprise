// Explicit browser-file allowlist. Never publish the repository root.
const fs = require('node:fs');
const path = require('node:path');
const root = path.resolve(__dirname, '..');
const output = path.join(root, 'dist');
const files = ['index.html', 'financial-rules.js', 'release.json', 'pwa.js', 'sw.js',
  'manifest.webmanifest', 'icons/icon-192.png', 'icons/icon-512.png',
  'vendor/supabase-2.119.0.js', 'vendor/supabase-LICENSE.txt', '_headers', '404.html'];
// dist is a fixed generated directory inside this checkout, never a supplied path.
if (fs.existsSync(output) && fs.lstatSync(output).isSymbolicLink()) throw Error('dist must not be a symlink');
fs.rmSync(output, { recursive: true, force: true });
fs.mkdirSync(output, { recursive: true });
for (const file of files) {
  const source = path.join(root, file);
  if (fs.lstatSync(source).isSymbolicLink()) throw Error(`Symlink forbidden: ${file}`);
  const dest = path.join(output, file);
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.copyFileSync(source, dest);
}
const version = JSON.parse(fs.readFileSync(path.join(output, 'release.json'), 'utf8')).version;
if (!fs.readFileSync(path.join(output, 'index.html'), 'utf8').includes(`const APP_RELEASE='${version}'`)) throw Error('Release versions differ');
console.log(`Built ${files.length} browser files for ${version}. SQL, server functions and private files excluded.`);
