// Optimizes source media from images/ into site/assets/img/ for the web.
//
// Usage:  node tools/optimize_media.mjs            (skip files that are already built)
//         node tools/optimize_media.mjs --force    (rebuild everything)
//         node tools/optimize_media.mjs --client-only   (only the client photos)
//
// Photos  images/<name>.jpg  ->  site/assets/img/<name>-{800,1400,2400}.{webp,jpg}
//         (portrait photos: 700/1200/1800). Double extensions like .jpg.jpg are handled.
// Cards   product photos listed in CARDS -> site/assets/img/<name>-card-{800,1400,2000}.{webp,jpg} (2:1)
// Client  images/client-photos/<name>.JPG (see CLIENT) -> site/assets/img/<name>-<w>.webp, source width and below, never upscaled
// Video   images/hero-video.mp4 -> site/assets/img/hero-1920.mp4 (< 4 MB) and hero-960.mp4 (light)
// Poster  images/hero-poster.jpg if present, otherwise a frame from the video
//         -> site/assets/img/hero-poster-{960,1920}.{webp,jpg}
//
// Needs: npm install (sharp, ffmpeg-static).
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import sharp from 'sharp';
import ffmpeg from 'ffmpeg-static';

const SRC = 'images';
const OUT = 'site/assets/img';
const force = process.argv.includes('--force');
fs.mkdirSync(OUT, { recursive: true });

const baseName = f => f.replace(/(\.(jpe?g|png|mp4|webp))+$/i, '').toLowerCase();
const fresh = p => !force && fs.existsSync(p);
const kb = p => Math.round(fs.statSync(p).size / 1024) + ' KB';

async function photo(file, name) {
  const src = path.join(SRC, file);
  const { width, height } = await sharp(src).metadata();
  const widths = height > width ? [700, 1200, 1800] : [800, 1400, 2400];
  for (const w of widths) {
    const size = Math.min(w, width);
    const jpg = path.join(OUT, `${name}-${w}.jpg`);
    const webp = path.join(OUT, `${name}-${w}.webp`);
    if (fresh(jpg) && fresh(webp)) continue;
    const img = sharp(src).rotate().resize({ width: size, withoutEnlargement: true });
    await img.clone().jpeg({ quality: 78, progressive: true, mozjpeg: true }).toFile(jpg);
    await img.clone().webp({ quality: 74 }).toFile(webp);
    console.log(`${name}-${w}: jpg ${kb(jpg)}, webp ${kb(webp)}`);
  }
}

// 2:1 card crops for the home page product cards. The card box takes the height left on the screen, so it runs
// from about 1:1 (tall screens) to 2:1 (short laptops); the page crops the centre with object-fit: cover, and the
// product stays whole at any of those proportions (a 4:3 box shows exactly the band below).
// The sources are portrait and the product (cork to seeds) is taller than a plain crop allows, so the
// crop takes the product band [top, bottom] (fractions of the source height) and, when that band is too tall
// for the width, widens the plain studio backdrop by repeating its edge columns ('copy' — 'mirror' doubles shadows).
// A landscape source lists instead { box: [left, top, right, bottom] of the product, crop: right edge to keep }
// (fractions) and optionally fill: the card is centred on the product, which takes that share of its width (default
// FILL; it stays whole in a box down to 2 × fill : 1),
// and the backdrop is widened on every side that needs it.
const RATIO = 2;
const FILL = .53;
const CARDS = {
  'product-oil-unrefined': [.1667, .932],
  'product-pellets': [.36, .9],   // taller band: the bowl + pellets are wide and must fit a ~1:1 box
  'product-briquettes': [.42, .9],
  'product-cake': { box: [.139, .29, .80, .968], crop: .915, fill: .46 },   // grey strip on the right; whole down to ~0.92:1
};

// Square crops for the products page spreads (desktop): the photo box there is as tall as the text beside it, so its
// proportion runs from about 0.7:1 to 1.2:1; a square with the product at the bottom (the page shows it with
// object-position: 50% 100%) keeps the product whole across that range. Same box / crop / fill format as CARDS.
const SPREADS = {
  'product-cake': { box: [.139, .29, .80, .968], crop: .915, fill: .62 },   // the landscape original: bowl and pieces whole
};

async function cardFromBox(file, name, cfg = CARDS[name], suffix = 'card', ratio = RATIO, widths = [800, 1400, 2000]) {
  const { box: [l, t, r, b], crop, fill = FILL } = cfg;
  const src = path.join(SRC, file);
  const { width: W, height: H } = await sharp(src).metadata();
  const keepW = Math.round(crop * W);
  const cw = Math.round((r - l) * W / fill), ch = Math.round(cw / ratio);
  const cx = Math.round((l + r) / 2 * W);
  const left = cx - Math.round(cw / 2), right = left + cw;
  const below = Math.round(.02 * ch);                              // a little backdrop under the product
  const top = Math.round(b * H) + below - ch, bottom = top + ch;
  for (const w of widths) {
    const jpg = path.join(OUT, `${name}-${suffix}-${w}.jpg`);
    const webp = path.join(OUT, `${name}-${suffix}-${w}.webp`);
    if (fresh(jpg) && fresh(webp)) continue;
    const x0 = Math.max(0, left), y0 = Math.max(0, top);
    const buf = await sharp(src).rotate()
      .extract({ left: x0, top: y0, width: Math.min(keepW, right) - x0, height: Math.min(H, bottom) - y0 })
      .extend({ left: x0 - left, right: Math.max(0, right - keepW), top: y0 - top, bottom: Math.max(0, bottom - H), extendWith: 'copy' })
      .toBuffer();
    const img = sharp(buf).resize({ width: w, height: Math.round(w / ratio), fit: 'cover' });
    await img.clone().jpeg({ quality: 78, progressive: true, mozjpeg: true }).toFile(jpg);
    await img.clone().webp({ quality: 74 }).toFile(webp);
    console.log(`${name}-${suffix}-${w}: jpg ${kb(jpg)}, webp ${kb(webp)}`);
  }
}

async function card(file, name) {
  if (!Array.isArray(CARDS[name])) return cardFromBox(file, name);
  const [t, b] = CARDS[name];
  const src = path.join(SRC, file);
  const { width: W, height: H } = await sharp(src).metadata();
  const top = Math.round(t * H);
  const h = Math.max(Math.round(b * H) - top, Math.round(W / RATIO));
  const side = Math.max(0, Math.round(h * RATIO) - W);
  for (const w of [800, 1400, 2000]) {
    const jpg = path.join(OUT, `${name}-card-${w}.jpg`);
    const webp = path.join(OUT, `${name}-card-${w}.webp`);
    if (fresh(jpg) && fresh(webp)) continue;
    const buf = await sharp(src).rotate()
      .extract({ left: 0, top, width: W, height: Math.min(h, H - top) })
      .extend({ left: Math.floor(side / 2), right: Math.ceil(side / 2), extendWith: 'copy' })
      .toBuffer();
    const img = sharp(buf).resize({ width: w, height: Math.round(w / RATIO), fit: 'cover' });
    await img.clone().jpeg({ quality: 78, progressive: true, mozjpeg: true }).toFile(jpg);
    await img.clone().webp({ quality: 74 }).toFile(webp);
    console.log(`${name}-card-${w}: jpg ${kb(jpg)}, webp ${kb(webp)}`);
  }
}

function video(file) {
  const src = path.join(SRC, file);
  const jobs = [
    // [output, width, maxrate] — 11 s at ~2.4 Mbit/s stays well under 4 MB
    [path.join(OUT, 'hero-1920.mp4'), 1920, '2400k'],
    [path.join(OUT, 'hero-960.mp4'), 960, '900k'],
  ];
  for (const [out, w, rate] of jobs) {
    if (fresh(out)) continue;
    execFileSync(ffmpeg, ['-hide_banner', '-loglevel', 'error', '-y', '-i', src,
      '-an', '-vf', `scale=${w}:-2`, '-c:v', 'libx264', '-preset', 'slow', '-crf', '26',
      '-maxrate', rate, '-bufsize', String(parseInt(rate) * 2) + 'k',
      '-pix_fmt', 'yuv420p', '-movflags', '+faststart', out]);
    console.log(`${path.basename(out)}: ${kb(out)}`);
  }
}

async function poster(videoFile) {
  const own = fs.readdirSync(SRC).find(f => baseName(f) === 'hero-poster');
  let src = own && path.join(SRC, own);
  if (!src) {
    fs.mkdirSync('.tmp', { recursive: true });
    src = '.tmp/hero-poster-frame.png';
    execFileSync(ffmpeg, ['-hide_banner', '-loglevel', 'error', '-y', '-ss', '0.4',
      '-i', path.join(SRC, videoFile), '-frames:v', '1', src]);
    console.log('hero-poster: no images/hero-poster.jpg, using a frame from the video');
  }
  for (const w of [960, 1920]) {
    const jpg = path.join(OUT, `hero-poster-${w}.jpg`);
    const webp = path.join(OUT, `hero-poster-${w}.webp`);
    if (fresh(jpg) && fresh(webp)) continue;
    const img = sharp(src).resize({ width: w, withoutEnlargement: true });
    await img.clone().jpeg({ quality: 80, progressive: true, mozjpeg: true }).toFile(jpg);
    await img.clone().webp({ quality: 76 }).toFile(webp);
  }
}

// The client's own photos: compressed sources, so the largest web size is the source width and nothing is upscaled.
// Not graded: no site grade recipe exists and these already carry their own warm look.
const CLIENT = {
  'sunflower-cross-section': [640, 960, 1280],
  'field-sunset': [480, 800, 1066],
};
for (const [name, widths] of Object.entries(CLIENT)) {
  const src = path.join(SRC, 'client-photos', `${name}.JPG`);
  if (!fs.existsSync(src)) continue;
  for (const w of widths) {
    const webp = path.join(OUT, `${name}-${w}.webp`);
    if (fresh(webp)) continue;
    await sharp(src).rotate().resize({ width: w, withoutEnlargement: true }).webp({ quality: 82, smartSubsample: true }).toFile(webp);
    console.log(`${name}-${w}: webp ${kb(webp)}`);
  }
}

// Newer client photos, straight from images/ (Telegram exports named photo_<id>_y, 3:4, ~960×1280). Each is cropped to
// its slot's ratio (crop = [top, bottom] in source pixels, full width) and saved under a readable name, never upscaled.
// ESG rows are 16:9 (mobile and the open desktop row): a 3:4 source can't hold both the hands and the straw at 16:9,
// so the crop keeps both hands and the twine whole. The About photo keeps 4:5 (its box changes ratio per breakpoint).
// Not graded either, for the same reason as above.
const CLIENT_CROPS = {
  'esg-social-weaving': { src: 'photo_5231407807804942365_y.jpg', crop: [188, 728], widths: [480, 800, 960] },  // 16:9, hands + twine
  'about-nature-wheat': { src: 'photo_5231407807804942362_y.jpg', crop: [40, 1240], widths: [480, 800, 959] },  // wheat bundles
};
for (const [name, { src: file, crop: [top, bottom], widths }] of Object.entries(CLIENT_CROPS)) {
  const src = path.join(SRC, file);
  if (!fs.existsSync(src)) continue;
  const { width } = await sharp(src).metadata();
  for (const w of widths) {
    const webp = path.join(OUT, `${name}-${w}.webp`);
    if (fresh(webp)) continue;
    await sharp(src).rotate().extract({ left: 0, top, width, height: bottom - top })
      .resize({ width: w, withoutEnlargement: true }).webp({ quality: 82, smartSubsample: true }).toFile(webp);
    console.log(`${name}-${w}: webp ${kb(webp)}`);
  }
}
if (process.argv.includes('--client-only')) process.exit(0);

const files = fs.readdirSync(SRC);
for (const f of files) {
  const name = baseName(f);
  if (/^photo_d+_y$/.test(name)) continue;   // raw client exports: only the crops above are used
  if (/\.(jpe?g|png)$/i.test(f) && name !== 'hero-poster') await photo(f, name);
  if (/\.(jpe?g|png)$/i.test(f) && CARDS[name]) await card(f, name);
  if (/\.(jpe?g|png)$/i.test(f) && SPREADS[name]) await cardFromBox(f, name, SPREADS[name], 'spread', 1, [800, 1400]);
}
const vid = files.find(f => /\.mp4$/i.test(f) && baseName(f).startsWith('hero'));
if (vid) { video(vid); await poster(vid); } else console.log('No hero video found in images/');
console.log('Done.');
