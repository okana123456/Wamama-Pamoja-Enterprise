const assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), vm = require('node:vm');
const root = path.resolve(__dirname, '..');
const vercelConfig=JSON.parse(fs.readFileSync(path.join(root,'vercel.json'),'utf8'));
assert.equal(vercelConfig.outputDirectory,'dist','Vercel must serve the browser allowlist, never the repository root');
assert.equal(vercelConfig.buildCommand,'node scripts/build-pages.cjs');
require('../scripts/build-pages.cjs');
const dist = path.join(root, 'dist');
const files = fs.readdirSync(dist, { recursive: true }).filter(f => fs.statSync(path.join(dist, f)).isFile());
assert.equal(files.length, 12);
for (const file of files) {
  assert(!/\.sql$|\.ts$|\.md$|\.env|private|\.git|\.Rhistory|tests|supabase[\\/]functions/.test(file));
  if (!file.endsWith('.png')) {
    const content = fs.readFileSync(path.join(dist, file), 'utf8');
    // The Supabase SDK contains the literal prefix for key-type detection.
    assert(!/sb_secret_[A-Za-z0-9_-]{20,}|-----BEGIN .*PRIVATE KEY-----|Deno\.env/.test(content));
    for (const match of content.matchAll(/eyJ[A-Za-z0-9_-]+\.([A-Za-z0-9_-]+)\.[A-Za-z0-9_-]+/g)) {
      const claims = JSON.parse(Buffer.from(match[1], 'base64url').toString());
      assert.equal(claims.role, 'anon', 'Only the public Supabase anon key belongs in browser code');
    }
  }
}
const manifest = JSON.parse(fs.readFileSync(path.join(dist, 'manifest.webmanifest')));
assert.equal(manifest.start_url, '/');
assert.equal(manifest.scope, '/');
for (const n of [192, 512]) {
  const icon = fs.readFileSync(path.join(dist, `icons/icon-${n}.png`));
  assert.equal(icon.readUInt32BE(16), n); assert.equal(icon.readUInt32BE(20), n);
}
const swHandlers = {}, fetched = [];
vm.runInNewContext(fs.readFileSync(path.join(dist, 'sw.js'), 'utf8'), {
  URL, self: { location: { origin: 'https://example.pages.dev' }, addEventListener: (k, fn) => swHandlers[k] = fn },
  fetch: (request, options) => { fetched.push(options); return Promise.resolve({ ok: true }); }
});
let responses = 0;
swHandlers.fetch({ request: { method: 'GET', url: 'https://example.pages.dev/' }, respondWith() { responses++; } });
swHandlers.fetch({ request: { method: 'GET', url: 'https://hqxanetwkvmcfaaewnzl.supabase.co/rest/v1/pb_loans' }, respondWith() { responses++; } });
swHandlers.fetch({ request: { method: 'GET', url: 'https://example.pages.dev/vendor/supabase-2.119.0.js' }, respondWith() { responses++; } });
swHandlers.fetch({ request: { method: 'POST', url: 'https://example.pages.dev/test' }, respondWith() { responses++; } });
assert.equal(responses, 1); assert.equal(fetched[0].cache, 'no-store');
const events = {}; let registered = false, updated = false, prompted = false, shown = false;
const dialog = { style: {}, setAttribute() {}, addEventListener() {}, showModal() { shown = true; } };
const scope = {
  window: { isSecureContext: true, addEventListener: (k, fn) => events[k] = fn, matchMedia: () => ({ matches: false }) },
  navigator: { userAgent: 'iPhone', serviceWorker: { register: async (url, opts) => {
    assert.equal(url, '/sw.js'); assert.equal(opts.updateViaCache, 'none'); registered = true;
    return { update() { updated = true; } };
  } } },
  document: { createElement: () => dialog, body: { appendChild() {} } }, console
};
vm.runInNewContext(fs.readFileSync(path.join(dist, 'pwa.js'), 'utf8'), scope);
(async () => {
  await scope.window.WamamaInstall.open(); assert(shown); assert(dialog.innerHTML.includes('Add to Home Screen'));
  events.beforeinstallprompt({ preventDefault() {}, async prompt() { prompted = true; }, userChoice: Promise.resolve({ outcome: 'accepted' }) });
  await scope.window.WamamaInstall.open(); assert(prompted); assert(registered); assert(updated);
  const html = fs.readFileSync(path.join(dist, 'index.html'), 'utf8');
  assert.equal((html.match(/data-install-app/g) || []).length, 2);
  assert(fs.existsSync(path.join(dist, '404.html')));
  console.log('PASS: browser allowlist, public-only key, real icon sizes, same-origin install, prompt/fallback, fresh registration, network-only worker and API bypass.');
})().catch(error => { console.error(error); process.exitCode = 1; });
