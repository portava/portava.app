import { atmosphere, closeView, editionSeals } from './editions.ts';
import { normalizeName, type CityDesign } from './catalog.ts';
import { cleanDistrict, lighting, original, postmarks, type StampStyle } from './personal.ts';
import { districtScene } from './districts.ts';
import { lettering } from './lettering.ts';
import { cityLandscape } from './landscapes.ts';
import { group, line, paper, path, Print, randomSeries, repeat } from './print.ts';

const palettes = [
  '192B4A 474583 ED9274 BE586E FFC04B', '1A413A 27807D B6DCAE 7EC6B7 FF894B',
  '142A4B 24779D 7CD7D3 419BAB FFC35C', '50213B A6474B FFAC66 F07852 FFDA58',
  '392442 A84978 F59387 925898 F8C761', '0B4045 167975 7BD3A3 137897 F9AC31',
  '5C2F2A A8563A F4AF5A F9925F F9D37A', '23315B 5265A3 93BDDB 323C82 FFAA45',
];

// For names with no bespoke plate, draw a city-specific print rather than
// borrowing the landmark of a nearby city. Stable across accounts and dates.
function skyline(p: Print) {
  const rnd = randomSeries(p.seed);
  const x = 35 + rnd(98);
  const sky = p.skyAt(x, 26 + rnd(25), 22 + rnd(15), (['sun','rays','moon','haze'] as const)[rnd(4)]);
  const middle = p.skyline(106, p.mid, 51, rnd(100000));
  const towers = repeat(6, i => {
    const w = 12 + rnd(13), h = 31 + rnd(55);
    const crown = [
      `M0 0L${w} -13V0Z`,
      `M2 0V-6H5V-11H${w-5}V-6H${w-2}V0Z`,
      `M0 0L${w/2} -13L${w} 0Z`,
      `M2 0V-4H${w-2}V0Z`,
    ][rnd(4)];
    return group(4 + 27*i + rnd(6), 107-h, 1, 1,
      path(p.ink,`M0 0H${w}V${h}H0Z` + crown)
      + (rnd(2) ? p.windows(3,4,Math.floor((w-3)/5),Math.floor((h-6)/7),p.light,5,7)
        : line(p.mid,2,repeat(3,j => `M${3+j*4} 5V${h}`))));
  });
  return sky + middle + towers + p.skyline(116, p.ink, 24) + p.birds(x < 84 ? 125 : 18, 21);
}

function edge(n: number) {
  const step = 192 / n;
  // Semicircular notches cut into all four edges of the paper.
  const r = step * .26;
  const cut = (dx: number, dy: number) => {
    const move = (length: number) => `l${dx*length} ${dy*length}`;
    return repeat(n, () => move(step/2-r) + `a${r} ${r} 0 0 0 ${2*r*dx} ${2*r*dy}` + move(step/2-r));
  };
  return 'M4 4' + cut(1,0) + cut(0,1) + cut(-1,0) + cut(0,-1) + 'Z';
}

const fine = edge(16);
const coarse = edge(12);

export function cityStampSvg(design: CityDesign, size: number, uid: string, style: StampStyle = original) {
  const { scene, seed } = design;
  const district = normalizeName(cleanDistrict(style.district));
  const local = districtScene(scene?.city, district);
  const palette = style.light === 'original' ? local?.colors ?? scene?.colors ?? palettes[seed % palettes.length] : lighting[style.light];
  const p = new Print(palette, seed, style.light);
  const mini = size < 56;
  const detail = size >= 116;
  const id = 'window' + uid.replace(/[^a-zA-Z0-9]/g, '');
  const frame = detail ? fine : coarse;
  const city = normalizeName(design.city);
  const country = district || normalizeName(design.country);
  const largeTitle = !detail || ((!country || country === city) && !(style.inscription || style.date));
  const height = mini ? 168 : largeTitle ? 125 : 116;
  const cut = seed % 3;
  const inset = cut === 0 ? 13 : cut === 1 ? 4 : 0;
  const mask = `M0 ${inset}L${inset} 0H${168-inset}L168 ${inset}V${height}H0Z`;
  const base = local?.draw(p) ?? scene?.draw(p) ?? cityLandscape(p, city) ?? skyline(p);
  const body = (local ? base : closeView(p, design, district, base)) + atmosphere(p,style);
  const sceneLayer = mini ? group(-32,0,1.38,1.45,body) : group(0,0,1,height / 116,body);
  const custom = detail && !!(style.inscription || style.date);
  const title = !mini ? lettering(city, custom ? 147 : largeTitle ? 162 : 151, 151, custom ? 17 : largeTitle ? 28 : 23, paper) : '';
  const note = custom ? lettering(normalizeName(style.inscription ?? country), 165, 151, 10, paper, true) +
    lettering(style.date || (style.inscription ? country : ''), 179, 134, 9, p.gold, true) : '';
  const caption = !custom && !largeTitle ? lettering(country, 174, 114, 9, '#FFE3A4', true)
    + line(p.gold,1.4,'M22 174H38M162 174H178')
    + path(p.gold,'M24 171L27 174L24 177L21 174ZM176 171L179 174L176 177L173 174Z') : '';
  const emblems = postmarks(p, style, design.city, mini, detail, 16 + height);
  const grain = randomSeries(seed);
  const flecks = detail ? path(paper, repeat(140,()=>`M${grain(165)} ${grain(113)}h${1 + grain(3)}v.75h-1Z`),.18) : '';
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 200" width="${size}" height="${size}">`
    + path(paper,frame) + line(p.ink,detail ? 1 : 1.8,frame,.5)
    + path(p.ink,'M12 12H188V188H12Z')
    + `<defs><clipPath id="${id}"><path d="${mask}"/></clipPath></defs>`
    + `<g transform="translate(16 16)"><g clip-path="url(#${id})">${sceneLayer}${flecks}</g>`
    + line(paper,1.15,mask) + '</g>' + emblems + editionSeals(p,style) + title + caption + note + '</svg>';
}
