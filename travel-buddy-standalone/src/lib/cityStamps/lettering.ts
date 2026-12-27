import { line } from './print.ts';

// Condensed block capitals. All strokes for a line of text share one path,
// which also keeps the type independent of installed fonts in shared images.
const letters: Record<string, string> = {
  A:'0,12 3,0 5,0 8,12|2,8 6,8', B:'0,0 6,0 8,2 8,4 6,6 0,6 6,6 8,8 8,10 6,12 0,12 0,0',
  C:'8,3 8,2 6,0 2,0 0,2 0,10 2,12 6,12 8,10 8,9', D:'0,0 5,0 8,3 8,9 5,12 0,12 0,0',
  E:'8,0 0,0 0,12 8,12|0,6 6,6', F:'8,0 0,0 0,12|0,6 6,6',
  G:'8,3 8,2 6,0 2,0 0,2 0,10 2,12 6,12 8,10 8,7 5,7', H:'0,0 0,12|8,0 8,12|0,6 8,6',
  I:'0,0 0,12', J:'8,0 8,10 6,12 2,12 0,10 0,8', K:'0,0 0,12|8,0 0,7|4,4 8,12',
  L:'0,0 0,12 8,12', M:'0,12 0,0 4,7 8,0 8,12', N:'0,12 0,0 8,12 8,0',
  O:'0,2 2,0 6,0 8,2 8,10 6,12 2,12 0,10 0,2', P:'0,12 0,0 6,0 8,2 8,5 6,7 0,7',
  Q:'0,2 2,0 6,0 8,2 8,10 6,12 2,12 0,10 0,2|5,9 9,13', R:'0,12 0,0 6,0 8,2 8,4 6,6 0,6|4,6 8,12',
  S:'8,2 6,0 2,0 0,2 0,4 2,6 6,6 8,8 8,10 6,12 2,12 0,10', T:'0,0 8,0|4,0 4,12',
  U:'0,0 0,10 2,12 6,12 8,10 8,0', V:'0,0 4,12 8,0', W:'0,0 1,12 4,6 7,12 8,0',
  X:'0,0 8,12|0,12 8,0', Y:'0,0 4,6 8,0|4,6 4,12', Z:'0,0 8,0 0,12 8,12',
  '-':'1,6 7,6', "'":'0,0 0,3', '.':'0,11 0,12',
};

export function lettering(text: string, cy: number, maxWidth: number, height: number, color: string, small = false) {
  if (!text) return '';
  // Cap the amount of path data generated from an arbitrary place name.
  // The full name remains available in the accessible label.
  const chars = [...text.slice(0, 64)];
  if (chars.length > 28) chars.splice(25, chars.length, '.', '.', '.');
  if (chars.some(c => c !== ' ' && !letters[c])) {
    // Leave writing systems outside the display alphabet to native shaping.
    const safe = chars.join('').replace(/[^\p{L}\p{M}\p{N} .'-]/gu,'');
    const size = Math.min(height, maxWidth / Math.max(1, chars.length));
    return `<text x="100" y="${cy + size * .34}" text-anchor="middle" fill="${color}" font-weight="bold" font-size="${size}">${safe}</text>`;
  }
  const gap = small ? 5.6 : 5;
  const advance = (c: string) => c === ' ' ? 6 : gap + ("I.'".includes(c) ? 0 : 8);
  const units = chars.reduce((sum,c)=>sum+advance(c),0) - gap;
  const sx = Math.min(height / 14, maxWidth / (units + 3));
  const sy = Math.min(height / 14, sx * 1.85);
  let x = 100 - units * sx / 2, d = '';
  for (const c of chars) {
    if (c !== ' ') {
      for (const stroke of letters[c].split('|')) {
        d += 'M' + stroke.split(' ').map(point => {
          const [u,v] = point.split(',').map(Number);
          return `${(x + u * sx).toFixed(2)} ${(cy + (v - 6) * sy).toFixed(2)}`;
        }).join(' ');
      }
    }
    x += advance(c) * sx;
  }
  return line(color, sx * (small ? 2.25 : 3.05), d).replace('stroke-linecap="round"', 'stroke-linecap="square"');
}
