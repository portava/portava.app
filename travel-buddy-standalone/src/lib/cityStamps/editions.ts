import { normalizeName, type CityDesign } from './catalog.ts';
import { neighborhoods, woodcuts, type Subject } from './neighborhoods.ts';
import { circle, group, hash, line, paper, path, randomSeries, repeat, type Print } from './print.ts';
import type { StampStyle } from './personal.ts';

const shore = new Set<Subject>(['surf','port','lake','ferry','river','yacht','bridge','lock','canal','lighthouse']);
const hillside = new Set<Subject>(['garden','rice','bamboo','hills','castle','temple','church']);

// Keep the city plate behind a closer engraved view. Shape, perspective,
// shoreline and architecture come from the area, independently of the label.
export function closeView(p: Print, design: CityDesign, area: string, cityPlate: string) {
  if (!design.scene || !area) return cityPlate;
  const entry = neighborhoods[design.scene.city]?.find(([name]) => normalizeName(name) === area);
  if (!entry) return cityPlate;
  const motif = entry[1];
  const rng = randomSeries(hash(design.city + '/' + area));
  const mirror = rng(2) === 1;
  const plate = group(mirror ? 17 : -17, -4, 1, .92, cityPlate);
  const front = shore.has(motif)
    ? path(p.mid, 'M0 79Q42 71 84 83T168 84V116H0Z') +
      line(p.light,1.8,repeat(18, () => 'M'+rng(166)+' '+(86+rng(30))+'h'+(6+rng(16)))) +
      path(p.ink,'M0 84L42 93L96 116H0Z') + line(p.gold,2,'M0 90L40 98L78 115')
    : hillside.has(motif)
      ? path(p.mid,'M0 53Q80 134 168 61V116H0Z') + path(p.ink,'M0 60Q36 100 168 105V116H0Z') +
        repeat(9,i=>{const x=i*19,y=79+rng(19);return line(p.ink,2,'M'+x+' '+y+'v23')+circle(i%3 ? p.ink : p.light,x,y,4+rng(6));}) +
        line(p.gold,2,'M38 114Q159 111 114 97T144 86')
      : path(p.ink,'M0 48L42 67V94L168 82V116H0Z') + path(p.mid,'M94 91L164 87L168 114H19Z') +
        line(p.gold,2,'M106 92L72 115M143 90L164 113') +
        repeat(4,i=>group(96+i*17,94-i*2,1,1,path(p.light,'M0 0l8 -1 5 4 -9 1Z')));
  const scene = mirror ? group(168,0,-1,1,front) : front;
  const factor = 1.65 + rng(5)*.08;
  const engraving = line(p.ink,4.6,woodcuts[motif][1])+line(p.gold,2.2,woodcuts[motif][1]);
  return path(p.sky,'M0 0H168V116H0Z') + plate + scene +
    group(mirror ? 124 : 44,73+rng(11),factor,factor,engraving);
}

const symbols = {
  solo: 'M0 -9a3 3 0 1 0 .1 0M-6 8V3Q0 -3 6 3V8',
  couple: 'M0 8C-23 -8 -4 -12 0 -4C5 -12 21 -8 0 8Z',
  family: 'M-8 7V-2M8 7V-2M0 9V4M-8 -10a2 2 0 1 0 .1 0M8 -10a2 2 0 1 0 .1 0M0 -3a2 2 0 1 0 .1 0',
  friends: 'M-5 -9a3 3 0 1 0 .1 0M5 -9a3 3 0 1 0 .1 0M-10 8Q-6 -6 0 6Q6 -6 10 8',
  business: 'M-10 -4H10V8H-10ZM-3 -5V-8H3V-5M-10 1H10M0 0V3',
  birthday: 'M-9 9V0H9V9ZM-9 4H9M-5 -4V-7M0 -4V-10M5 -4V-7',
  anniversary: 'M3 0a6 6 0 1 0 0 .1M10 0a6 6 0 1 0 0 .1',
  honeymoon: 'M-3 -9Q-7 6 9 3Q3 13 -6 7Q-14 -2 -3 -9ZM5 -8V-2M2 -5H8',
  first: 'M-10 -1L10 -9L4 10L0 2ZM0 2L10 -9',
};
export function atmosphere(p: Print, s: StampStyle) {
  const rng = randomSeries(p.seed);
  let art = '';
  if (s.season) {
    const tone = {spring:'#FFAFBF',summer:'#F7CD39',autumn:'#F47629',winter:'#D9F5FF'}[s.season];
    art += line(p.ink,2.4,'M-3 24Q20 13 52 2M15 16L10 0M28 10L36 23M118 -1L172 22M143 10L128 24');
    art += repeat(26,i=>{
      const d = rng(42), x = i%2 ? d : 168-d, y = 18-d*.36+rng(11)-5;
      if (s.season === 'spring') return group(x,y,1,1,repeat(5,j=>circle(tone,3*Math.sin(j*1.257),3*Math.cos(j*1.257),2.1))+circle(paper,0,0,1.4));
      if (s.season === 'winter') return circle(tone,x,y,2+rng(4));
      return group(x,y,i%2 ? 1 : -1,1,path(tone,s.season === 'summer'?'M-2 -2Q10 -7 7 6Z':'M-2 0L0 -6L2 -1L6 -3L3 3L0 5L-6 -2Z'));
    });
  }
  if (s.weather === 'fog') art += line(paper,6,'M-5 34H66M53 48H149M120 61H173M20 79H107M-10 89H44',.43);
  if (s.weather === 'rain') art += line(paper,1.4,repeat(65,()=> 'M'+rng(170)+' '+rng(113)+'l-3 8'),.68);
  if (s.weather === 'snow') art += repeat(46,()=>circle(paper,rng(168),rng(116),1+rng(2),.85));
  if (s.weather === 'sun') art += group(130,30,1,1,circle('#FFD446',14,0,13)+line(paper,2,'M14 -21V-17M-7 0H-3M14 17V21M31 0H34M0 14L3 11M0 -14L3 -11M25 -11L28 -14M25 11L28 14'));
  if (s.culture) {
    const mark = s.culture === 'food' ? 'M-11 0H11Q0 17 -11 0ZM-3 -2L5 -10M2 -2L10 -10' :
      woodcuts[s.culture === 'ride' ? 'tram' : s.culture === 'festival' ? 'lantern' : 'arch'][1];
    art += group(84,94,1,1,path(p.ink,'M-17 -15H17V11L0 18L-17 11Z') + line(paper,1.8,mark));
  }
  return art;
}

export function editionSeals(p: Print,s: StampStyle) {
  const seal = (x:number, icon: string) => group(x,37,1,1,circle(p.ink,0,0,16)+circle(paper,0,0,13)+line(p.ink,2,icon));
  const n = s.edition ? ['first','second','third','return'].indexOf(s.edition)+1 : 0;
  return (s.trip ? seal(37,symbols[s.trip]) : '') + (s.occasion ? seal(163,symbols[s.occasion]) : '') +
    repeat(n,i=>group(100-(n-1)*6+i*12,23,1,1,path(p.gold,'M0 -6L5 0L0 6L-5 0Z')+circle(p.ink,0,0,1.4)));
}
