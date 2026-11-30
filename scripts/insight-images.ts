import { createHash } from 'node:crypto';
import sharp from 'sharp';

export async function insightImageFingerprint(thumbnail: Buffer) {
  const pixels = await sharp(thumbnail)
    .resize(9, 8, { fit: 'fill' })
    .greyscale()
    .raw()
    .toBuffer();
  let hash = 0n;
  for (let row = 0; row < 8; row++) {
    for (let column = 0; column < 8; column++) {
      const index = row * 9 + column;
      hash = (hash << 1n) | BigInt(pixels[index] > pixels[index + 1]);
    }
  }
  return hash;
}

export function hasMatchingInsightImage(fingerprints: ReadonlySet<bigint>, hash: bigint) {
  for (const previous of fingerprints) {
    let difference = previous ^ hash;
    // Up to four different bits allows for small resize and recompression differences.
    for (let bit = 0; bit < 4 && difference; bit++) difference &= difference - 1n;
    if (!difference) return true;
  }
  return false;
}

const coverPalettes = [
  { background: '#0E3049', light: '#70CEE3', accent: '#CFF5FC' },
  { background: '#123A43', light: '#70CCB6', accent: '#D4F5E5' },
  { background: '#223254', light: '#A6BBFF', accent: '#E2E9FF' },
  { background: '#3C302F', light: '#F4B584', accent: '#FFE9CF' },
] as const;

const escapeText = (text: string) => text.replace(/[&<>]/g, (char) => (
  char === '&' ? '&amp;' : char === '<' ? '&lt;' : '&gt;'
));

export async function createInsightCover(slug: string, title: string, category: string) {
  const seed = createHash('sha256').update(slug).digest();
  const palette = coverPalettes[seed[0] % coverPalettes.length];

  const lines: string[] = [];
  for (const word of title.split(/\s+/)) {
    const last = lines.at(-1);
    if (last && `${last} ${word}`.length <= 27) lines[lines.length - 1] = `${last} ${word}`;
    else lines.push(word);
  }
  const titleLines = lines.slice(0, 5);
  if (lines.length > titleLines.length) titleLines[4] += '…';

  // Keep the drawing beside the headline so both stay readable in a cropped card.
  const points = Array.from({ length: 7 }, (_, index) => {
    const x = 755 + (index % 3) * 110 + seed[index + 1] % 62;
    const y = 185 + index * 54 + seed[index + 8] % 42;
    return { x, y, radius: 14 + seed[index + 15] % 34 };
  });
  const diagram = points.map(({ x, y, radius }, index) => `
    <circle cx="${x}" cy="${y}" r="${radius}" fill="${palette.light}" fill-opacity=".17"/>
    <circle cx="${x}" cy="${y}" r="${5 + index % 3}" fill="${palette.accent}"/>
  `).join('');
  const heading = titleLines.map((line, index) => (
    `<text x="104" y="${305 + index * 60}">${escapeText(line)}</text>`
  )).join('');
  const drawing = Buffer.from(`
    <svg xmlns="http://www.w3.org/2000/svg" width="1200" height="760" viewBox="0 0 1200 760">
      <rect width="1200" height="760" fill="${palette.background}"/>
      <circle cx="1070" cy="385" r="325" fill="none" stroke="${palette.light}" stroke-opacity=".22"/>
      <circle cx="1070" cy="385" r="244" fill="none" stroke="${palette.light}" stroke-opacity=".22"/>
      <polyline points="${points.map(({ x, y }) => `${x},${y}`).join(' ')}" fill="none" stroke="${palette.light}" stroke-opacity=".7" stroke-width="2"/>
      ${diagram}
      <path d="M104 207h52" fill="none" stroke="${palette.light}" stroke-width="4"/>
      <text x="104" y="179" fill="${palette.accent}" font-family="sans-serif" font-size="22" font-weight="600" letter-spacing="3">${escapeText(category.toUpperCase())}</text>
      <g fill="#fff" font-family="sans-serif" font-size="44" font-weight="600">${heading}</g>
    </svg>
  `);
  const [large, small] = await Promise.all([
    sharp(drawing).webp({ quality: 86 }).toBuffer(),
    sharp(drawing).resize(640).webp({ quality: 83 }).toBuffer(),
  ]);
  return { large, small };
}
