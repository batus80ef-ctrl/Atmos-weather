import fs from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';

const assetsDir = path.resolve(process.cwd(), 'assets');
fs.mkdirSync(assetsDir, { recursive: true });

// 1024x1024 Deep Night Sapphire + Atmospheric Glow Background
const backgroundSvg = `
<svg xmlns="http://www.w3.org/2000/svg" width="1024" height="1024" viewBox="0 0 1024 1024">
  <defs>
    <linearGradient id="bgGrad" x1="0%" y1="0%" x2="100%" y2="100%">
      <stop offset="0%" stop-color="#050b1f"/>
      <stop offset="52%" stop-color="#0d2252"/>
      <stop offset="100%" stop-color="#173e8a"/>
    </linearGradient>
    <radialGradient id="topGlow" cx="62%" cy="34%" r="55%">
      <stop offset="0%" stop-color="#38bdf8" stop-opacity="0.28"/>
      <stop offset="55%" stop-color="#0ea5e9" stop-opacity="0.08"/>
      <stop offset="100%" stop-color="#050b1f" stop-opacity="0"/>
    </radialGradient>
    <radialGradient id="amberAmbient" cx="38%" cy="38%" r="40%">
      <stop offset="0%" stop-color="#fbbf24" stop-opacity="0.16"/>
      <stop offset="100%" stop-color="#fbbf24" stop-opacity="0"/>
    </radialGradient>
  </defs>
  <rect width="1024" height="1024" fill="url(#bgGrad)"/>
  <rect width="1024" height="1024" fill="url(#topGlow)"/>
  <rect width="1024" height="1024" fill="url(#amberAmbient)"/>
  <!-- Subtle turquoise barometric/radar arcs -->
  <g fill="none" stroke-linecap="round">
    <circle cx="512" cy="512" r="415" stroke="#22d3ee" stroke-opacity="0.16" stroke-width="4" stroke-dasharray="18 14"/>
    <circle cx="512" cy="512" r="345" stroke="#38bdf8" stroke-opacity="0.22" stroke-width="5"/>
    <path d="M 155 620 A 380 380 0 0 1 869 620" stroke="#2dd4bf" stroke-opacity="0.28" stroke-width="4"/>
  </g>
</svg>
`;

// 1024x1024 Adaptive Foreground Emblem (Warm Sun + Liquid Glass Frosted Cloud + Turquoise Radar Arc)
const foregroundSvg = `
<svg xmlns="http://www.w3.org/2000/svg" width="1024" height="1024" viewBox="0 0 1024 1024">
  <defs>
    <radialGradient id="sunHalo" cx="50%" cy="50%" r="50%">
      <stop offset="0%" stop-color="#fef08a" stop-opacity="0.95"/>
      <stop offset="50%" stop-color="#fbbf24" stop-opacity="0.45"/>
      <stop offset="100%" stop-color="#f59e0b" stop-opacity="0"/>
    </radialGradient>
    <radialGradient id="sunCore" cx="38%" cy="32%" r="68%">
      <stop offset="0%" stop-color="#fef9c3"/>
      <stop offset="48%" stop-color="#fde047"/>
      <stop offset="100%" stop-color="#f59e0b"/>
    </radialGradient>
    <linearGradient id="cloudBack" x1="0%" y1="0%" x2="0%" y2="100%">
      <stop offset="0%" stop-color="#e0f2fe" stop-opacity="0.72"/>
      <stop offset="100%" stop-color="#94a3b8" stop-opacity="0.48"/>
    </linearGradient>
    <linearGradient id="cloudGlass" x1="0%" y1="0%" x2="100%" y2="100%">
      <stop offset="0%" stop-color="#ffffff" stop-opacity="0.95"/>
      <stop offset="55%" stop-color="#e2e8f0" stop-opacity="0.82"/>
      <stop offset="100%" stop-color="#94a3b8" stop-opacity="0.68"/>
    </linearGradient>
    <linearGradient id="radarArc" x1="0%" y1="0%" x2="100%" y2="0%">
      <stop offset="0%" stop-color="#2dd4bf" stop-opacity="0.15"/>
      <stop offset="50%" stop-color="#22d3ee" stop-opacity="0.95"/>
      <stop offset="100%" stop-color="#38bdf8" stop-opacity="0.25"/>
    </linearGradient>
  </defs>

  <!-- Centered inner safe zone (scaled ~68% for Android adaptive mask safety) -->
  <g transform="translate(512, 512) scale(0.76) translate(-512, -512)">
    <!-- Outer turquoise radar sweep arc -->
    <path d="M 215 628 A 330 330 0 0 0 809 628" fill="none" stroke="url(#radarArc)" stroke-width="10" stroke-linecap="round"/>
    <path d="M 272 678 A 272 272 0 0 0 752 678" fill="none" stroke="#7dd3fc" stroke-opacity="0.48" stroke-width="5" stroke-dasharray="14 14" stroke-linecap="round"/>

    <!-- Warm Golden Sun Sphere behind frosted glass cloud -->
    <circle cx="628" cy="368" r="205" fill="url(#sunHalo)"/>
    <circle cx="628" cy="368" r="118" fill="url(#sunCore)"/>

    <!-- Back translucent glass cloud puff -->
    <path d="M 355 520 H 685 A 82 82 0 0 0 702 358 A 118 118 0 0 0 478 320 A 92 92 0 0 0 355 520 Z"
          fill="url(#cloudBack)"/>

    <!-- Front Liquid Glass Frosted Cloud with crisp specular top edge -->
    <path d="M 258 618 H 712 A 104 104 0 0 0 732 414 A 148 148 0 0 0 446 352 A 118 118 0 0 0 258 618 Z"
          fill="url(#cloudGlass)"
          stroke="#ffffff"
          stroke-opacity="0.58"
          stroke-width="4.5"/>

    <!-- Minimalist barometric dot accents beneath cloud -->
    <circle cx="380" cy="698" r="8" fill="#2dd4bf" fill-opacity="0.9"/>
    <circle cx="512" cy="726" r="10" fill="#38bdf8"/>
    <circle cx="644" cy="698" r="8" fill="#fde047" fill-opacity="0.9"/>
  </g>
</svg>
`;

// 2732x2732 Dark Atmospheric Splash Screen
const splashSvg = `
<svg xmlns="http://www.w3.org/2000/svg" width="2732" height="2732" viewBox="0 0 2732 2732">
  <defs>
    <linearGradient id="spBg" x1="0%" y1="0%" x2="0%" y2="100%">
      <stop offset="0%" stop-color="#040814"/>
      <stop offset="50%" stop-color="#0a193b"/>
      <stop offset="100%" stop-color="#0f2554"/>
    </linearGradient>
    <radialGradient id="spGlow" cx="50%" cy="46%" r="36%">
      <stop offset="0%" stop-color="#38bdf8" stop-opacity="0.24"/>
      <stop offset="55%" stop-color="#0ea5e9" stop-opacity="0.06"/>
      <stop offset="100%" stop-color="#040814" stop-opacity="0"/>
    </radialGradient>
    <radialGradient id="spSun" cx="40%" cy="35%" r="65%">
      <stop offset="0%" stop-color="#fef9c3"/>
      <stop offset="50%" stop-color="#fde047"/>
      <stop offset="100%" stop-color="#f59e0b"/>
    </radialGradient>
    <linearGradient id="spCloud" x1="0%" y1="0%" x2="100%" y2="100%">
      <stop offset="0%" stop-color="#ffffff" stop-opacity="0.95"/>
      <stop offset="100%" stop-color="#94a3b8" stop-opacity="0.72"/>
    </linearGradient>
  </defs>
  <rect width="2732" height="2732" fill="url(#spBg)"/>
  <rect width="2732" height="2732" fill="url(#spGlow)"/>
  <g fill="#e2e8f0" fill-opacity="0.55">
    <circle cx="540" cy="610" r="4"/><circle cx="2120" cy="480" r="3.5"/>
    <circle cx="780" cy="390" r="2.8"/><circle cx="1950" cy="820" r="3"/>
    <circle cx="420" cy="1860" r="3.5"/><circle cx="2240" cy="1980" r="4"/>
  </g>
  <g transform="translate(854, 790)">
    <circle cx="512" cy="512" r="460" fill="none" stroke="#22d3ee" stroke-opacity="0.18" stroke-width="5"/>
    <circle cx="512" cy="512" r="360" fill="none" stroke="#38bdf8" stroke-opacity="0.24" stroke-width="4" stroke-dasharray="18 16"/>
    <circle cx="628" cy="368" r="122" fill="url(#spSun)"/>
    <path d="M 258 618 H 712 A 104 104 0 0 0 732 414 A 148 148 0 0 0 446 352 A 118 118 0 0 0 258 618 Z"
          fill="url(#spCloud)" stroke="#ffffff" stroke-opacity="0.6" stroke-width="5"/>
  </g>
  <text x="1366" y="1910" text-anchor="middle" fill="#ffffff" font-family="-apple-system, BlinkMacSystemFont, sans-serif" font-size="88" font-weight="300" letter-spacing="12">GEMINI ATMOS</text>
  <text x="1366" y="1995" text-anchor="middle" fill="#7dd3fc" font-family="-apple-system, BlinkMacSystemFont, sans-serif" font-size="34" font-weight="600" letter-spacing="6">OPERATIONAL METEOROLOGY</text>
</svg>
`;

async function main() {
  const bgBuf = await sharp(Buffer.from(backgroundSvg)).png().toBuffer();
  const fgBuf = await sharp(Buffer.from(foregroundSvg)).png().toBuffer();

  await sharp(bgBuf).toFile(path.join(assetsDir, 'icon-background.png'));
  await sharp(fgBuf).toFile(path.join(assetsDir, 'icon-foreground.png'));

  // Composite icon.png from background + foreground (1024x1024)
  await sharp(bgBuf)
    .composite([{ input: fgBuf, blend: 'over' }])
    .png()
    .toFile(path.join(assetsDir, 'icon.png'));

  await sharp(Buffer.from(splashSvg))
    .png()
    .toFile(path.join(assetsDir, 'splash.png'));

  console.log('Generated custom Liquid Glass assets in assets/ successfully.');
}

main().catch((err) => {
  console.error('Asset generation failed:', err);
  process.exit(1);
});
