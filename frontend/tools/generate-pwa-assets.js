/**
 * تولید مشترک همه‌ی آیکن‌ها و splashهای PWA و اندروید برای پنل کارکنان و پرتال مشترکین از لوگوی انرهاب.
 * تکرارپذیر: node tools/generate-pwa-assets.js [--target=panel|portal|all]
 */
const fs = require('fs');
const path = require('path');
const sharp = require('sharp');

const root = path.join(__dirname, '..');
const repoRoot = path.join(root, '..');
const ICON_BG = '#ffffff';
const NIGHT_BG = '#0f172a';
const PNG = { compressionLevel: 9 };

function withSvgSize(svgText, size) {
  return svgText
    .replace(/\bwidth="[^"]*"/, `width="${size}"`)
    .replace(/\bheight="[^"]*"/, `height="${size}"`);
}

function makeIconRenderer(svgBuf) {
  return (size) => sharp(svgBuf, { density: 384 }).resize(size, size).png().toBuffer();
}

async function save(file, pipeline) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  await pipeline.png(PNG).toFile(file);
  console.log('wrote', path.relative(root, file));
}

async function onCanvas(icon, w, h, ratio, background) {
  const inner = Math.round(Math.min(w, h) * ratio);
  return sharp({ create: { width: w, height: h, channels: 4, background } })
    .composite([{ input: await icon(inner), gravity: 'centre' }]);
}

async function shaped(icon, size, ratio, round) {
  const r = round ? size / 2 : Math.round(size * 0.18);
  const mask = Buffer.from(
    `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}">` +
    `<rect width="${size}" height="${size}" rx="${r}" ry="${r}" fill="#fff"/></svg>`
  );
  const base = await (await onCanvas(icon, size, size, ratio, ICON_BG)).png().toBuffer();
  return sharp(base).composite([{ input: mask, blend: 'dest-in' }]);
}

async function writeIco(icon, file, sizes) {
  const pngs = await Promise.all(sizes.map(async (s) => (await shaped(icon, s, 0.92, false)).png().toBuffer()));
  const header = Buffer.alloc(6 + 16 * sizes.length);
  header.writeUInt16LE(0, 0);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(sizes.length, 4);
  let offset = header.length;
  sizes.forEach((s, i) => {
    const e = 6 + 16 * i;
    header.writeUInt8(s >= 256 ? 0 : s, e);
    header.writeUInt8(s >= 256 ? 0 : s, e + 1);
    header.writeUInt16LE(1, e + 4);
    header.writeUInt16LE(32, e + 6);
    header.writeUInt32LE(pngs[i].length, e + 8);
    header.writeUInt32LE(offset, e + 12);
    offset += pngs[i].length;
  });
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, Buffer.concat([header, ...pngs]));
  console.log('wrote', path.relative(root, file));
}

async function generateAndroidRes(icon, androidRes, splashBg) {
  if (!fs.existsSync(androidRes)) return;
  const legacy = { ldpi: 36, mdpi: 48, hdpi: 72, xhdpi: 96, xxhdpi: 144, xxxhdpi: 192 };
  for (const [d, s] of Object.entries(legacy)) {
    const dir = path.join(androidRes, `mipmap-${d}`);
    await save(path.join(dir, 'ic_launcher.png'), await shaped(icon, s, 0.8, false));
    await save(path.join(dir, 'ic_launcher_round.png'), await shaped(icon, s, 0.72, true));
    // لایه‌های adaptive (۱۰۸dp)؛ ic_launcher.xml هر دو را ۱۶.۷٪ inset می‌کند
    const a = Math.round(s * 2.25);
    await save(
      path.join(dir, 'ic_launcher_foreground.png'),
      await onCanvas(icon, a, a, 0.78, { r: 0, g: 0, b: 0, alpha: 0 })
    );
    await save(
      path.join(dir, 'ic_launcher_background.png'),
      sharp({ create: { width: a, height: a, channels: 4, background: ICON_BG } })
    );
  }
  const splashDirs = fs.readdirSync(androidRes).filter((d) => d.startsWith('drawable'));
  for (const d of splashDirs) {
    const file = path.join(androidRes, d, 'splash.png');
    if (fs.existsSync(file)) {
      const { width, height } = await sharp(file).metadata();
      const bg = /night/.test(file) ? NIGHT_BG : splashBg;
      await save(file, await onCanvas(icon, width, height, 0.3, bg));
    }
  }
}

async function generatePanel() {
  const iconsDir = path.join(root, 'public', 'icons');
  const repoLogoSvg = path.join(repoRoot, 'logo', 'enerhub_symbol_only.svg');
  const fallbackSvg = path.join(iconsDir, 'icon-512x512.svg');
  const rawSvgText = fs.readFileSync(fs.existsSync(repoLogoSvg) ? repoLogoSvg : fallbackSvg, 'utf8');
  const svg512Text = withSvgSize(rawSvgText, 512);
  fs.mkdirSync(iconsDir, { recursive: true });
  fs.writeFileSync(fallbackSvg, svg512Text, 'utf8');
  console.log('wrote', path.relative(root, fallbackSvg));

  for (const s of [72, 96, 128, 144, 152, 192, 384]) {
    fs.writeFileSync(path.join(iconsDir, `icon-${s}x${s}.svg`), withSvgSize(rawSvgText, s), 'utf8');
  }

  const icon = makeIconRenderer(Buffer.from(svg512Text, 'utf8'));
  const manifest = JSON.parse(fs.readFileSync(path.join(root, 'public', 'manifest.webmanifest'), 'utf8'));
  const splashBg = manifest.background_color || '#f1f5f9';

  for (const s of [96, 192, 512]) {
    await save(path.join(iconsDir, `icon-${s}x${s}.png`), sharp(await icon(s)));
  }
  for (const s of [192, 512]) {
    await save(path.join(iconsDir, `icon-maskable-${s}x${s}.png`), await onCanvas(icon, s, s, 0.68, ICON_BG));
  }
  for (const s of [152, 167, 180]) {
    await save(path.join(iconsDir, `apple-touch-icon-${s}.png`), await onCanvas(icon, s, s, 0.84, ICON_BG));
  }
  const splashes = [[1170, 2532], [1179, 2556], [1290, 2796], [1284, 2778], [750, 1334], [1125, 2436], [828, 1792]];
  for (const [w, h] of splashes) {
    await save(path.join(iconsDir, `apple-splash-${w}x${h}.png`), await onCanvas(icon, w, h, 0.25, splashBg));
  }
  await writeIco(icon, path.join(root, 'public', 'favicon.ico'), [16, 32, 48]);
  await generateAndroidRes(icon, path.join(root, 'android', 'app', 'src', 'main', 'res'), splashBg);
}

async function generatePortal() {
  const portalPublic = path.join(root, 'src', 'app', 'modules', 'energy', 'portal', 'public');
  const svgPath = path.join(portalPublic, 'enerhub-symbol.svg');
  const rawSvgText = fs.readFileSync(svgPath, 'utf8');
  const icon = makeIconRenderer(Buffer.from(withSvgSize(rawSvgText, 512), 'utf8'));
  const iconsDir = path.join(portalPublic, 'icons');

  const manifestPath = path.join(portalPublic, 'manifest.webmanifest');
  const manifest = fs.existsSync(manifestPath)
    ? JSON.parse(fs.readFileSync(manifestPath, 'utf8'))
    : {};
  const splashBg = manifest.background_color || '#eef3fc';

  for (const s of [192, 512]) {
    await save(path.join(iconsDir, `icon-${s}x${s}.png`), sharp(await icon(s)));
    await save(path.join(iconsDir, `icon-maskable-${s}x${s}.png`), await onCanvas(icon, s, s, 0.68, ICON_BG));
  }
  await save(path.join(iconsDir, 'apple-touch-icon-180.png'), await onCanvas(icon, 180, 180, 0.84, ICON_BG));
  await generateAndroidRes(icon, path.join(root, 'portal-mobile', 'android', 'app', 'src', 'main', 'res'), splashBg);
}

async function main() {
  const targetArg = process.argv.find((a) => a.startsWith('--target='));
  const target = targetArg ? targetArg.slice('--target='.length) : 'all';
  if (target === 'panel' || target === 'all') await generatePanel();
  if (target === 'portal' || target === 'all') await generatePortal();
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
