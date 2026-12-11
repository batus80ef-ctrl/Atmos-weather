import fs from 'node:fs';
import path from 'node:path';
import { build } from 'esbuild';

const root = process.cwd();
const distDir = path.join(root, 'dist');
const runNumRaw = process.env.GITHUB_RUN_NUMBER || '1';
const buildNumber = Number.parseInt(runNumRaw, 10) || 1;
const version = `1.0.${buildNumber}`;
const builtAt = new Date().toISOString();

fs.rmSync(distDir, { recursive: true, force: true });
fs.mkdirSync(distDir, { recursive: true });

await build({
  entryPoints: [path.join(root, 'app.js')],
  bundle: true,
  format: 'iife',
  platform: 'browser',
  target: ['es2020'],
  minify: false,
  banner: {
    js: `window.__ATMOS_BUILD__ = ${JSON.stringify({ version, buildNumber, builtAt })};`
  },
  outfile: path.join(distDir, 'app.bundle.js')
});

// Keep root app.bundle.js synchronized for direct file:// or HTTP opening
fs.copyFileSync(path.join(distDir, 'app.bundle.js'), path.join(root, 'app.bundle.js'));

for (const file of ['index.html', 'styles.css']) {
  fs.copyFileSync(path.join(root, file), path.join(distDir, file));
}

if (fs.existsSync(path.join(root, 'assets'))) {
  fs.cpSync(path.join(root, 'assets'), path.join(distDir, 'assets'), { recursive: true });
}

fs.writeFileSync(
  path.join(distDir, 'ota-update.json'),
  JSON.stringify(
    {
      version,
      buildNumber,
      builtAt,
      notes: `Gemini Atmos Operational Release v${version} (Build #${buildNumber})`
    },
    null,
    2
  )
);

const stat = fs.statSync(path.join(distDir, 'app.bundle.js'));
console.log(`Built dist/app.bundle.js (${stat.size} bytes) v${version} (#${buildNumber})`);
