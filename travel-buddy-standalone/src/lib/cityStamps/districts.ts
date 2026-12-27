import { circle, group, line, paper, path, repeat, type Print } from './print.ts';
import { landmark, type Drawing } from './landmark.ts';

interface Illustration {
  colors: string;
  draw: (p: Print) => string;
}

// A second, closer view of the city. Keep the subject inside the middle
// 120 units so the same drawing also reads on the smallest passport tile.
function asakusa(p: Print) {
  const red = '#D73734';
  const pillar = path(p.ink, 'M10 18H39V29H34V111H37V116H12V111H15V29H10Z')
    + path(red, 'M18 27H31V110H18Z') + line(p.gold, 3, 'M21 29V109M16 31H33M16 104H33')
    + path(p.ink, 'M0 30H14V34H0ZM34 30H57V34H34ZM0 89H16V95H0Z');
  return p.skyAt(43,44,28,'haze') + p.skyline(105,p.mid,18)
    + path(p.ink,'M0 0H168V20H0ZM0 108H168V116H0Z')
    + pillar + group(168,0,-1,1,pillar)
    + path(red,'M0 2H168V9H0ZM0 14H168V18H0Z')
    + path(p.gold,repeat(14,i=>`M${i*12} 1h5v6h-5Z`))
    + path(p.ink,'M79 12H89V31H79ZM60 22H108V36H60ZM63 89H105V102H63ZM79 102H89V110H79Z')
    + path(p.gold,'M65 25H103V30H65ZM67 95H101V99H67Z')
    + path(p.ink,'M61 31C38 36 39 88 62 94H106C129 88 130 36 107 31Z')
    + path(red,'M63 34C43 41 44 84 64 91H104C124 84 125 41 105 34Z')
    + path('#FF7752','M66 34Q48 61 66 91H76Q70 61 76 34Z')
    + line(p.ink,1.4,repeat(9,i=>`M${i===0||i===8?57:51} ${39+i*5.7}q30 5 ${i===0||i===8?54:66} 0`),.37)
    // The first character on the Kaminarimon lantern, 雷.
    + line(paper,3,'M72 42H96M84 42V57M68 55V48H100V55M73 54H78M90 54H95M72 59H78M90 59H96M71 64H97V84H71ZM71 74H97M84 65V84')
    + line(paper,1.7,'M36 110H74M86 113H134');
}

function shibuya(p: Print) {
  const pink = '#FA5262';
  const signs = path(p.ink,'M0 3L28 11V24L54 29V18H71V69H0Z')
    + path(p.mid,'M30 27L51 31V60H30Z')
    + p.windows(57,23,3,6,p.light,4,6)
    + path(pink,'M2 10L25 16V45H2Z')
    + path(paper,'M5 30L15 22L23 35L14 32L10 39Z')
    + path(p.gold,'M33 32L49 35V54H33Z')
    + line(p.ink,2,'M36 38L46 48M36 46L46 40')
    + line(p.light,2,'M2 51H25M2 57H18M35 58H48');
  const walker = (x: number, y: number, scale: number, jacket: string) =>
    group(x,y,scale,Math.abs(scale),circle(paper,0,-15,2.9) + circle(p.ink,0,-15,2.1)
      + line(p.ink,2.2,'M-5 0L0 -6L4 0M-5 -8L0 -12L6 -8')
      + path(jacket,'M-2 -13H2L3 -6H-3Z'));
  const crossing = path(paper, repeat(9,i=> {
    const y = 68 + i*3 + i*i*.34, x = 23 + 1.23*(y-68);
    return `M${x} ${y}h${18+i*3.2}l${3+i*.49} ${1.8+i*.38}h-${19+i*3.2}Z`;
  }));
  return p.skyAt(89,30,20) + p.skyline(67,p.mid,26)
    + signs + group(168,-9,-.89,1.14,signs)
    + path(p.ink,'M93 64V21L113 14L133 19V65ZM0 65H168V116H0Z')
    + path(p.gold,'M97 25L114 20L129 24V44H97Z')
    + circle(pink,113,33,9) + path(paper,'M110 28L118 33L110 38Z')
    + line(paper,2,'M99 49H127M99 54H118M103 59H126')
    + line(p.mid,2,'M0 73L168 104M0 104L168 73')
    + crossing + group(168,0,-1,1,crossing)
    + path(paper,'M0 88L27 81L31 84L0 95ZM168 88L141 81L137 84L168 95ZM0 102L38 90L44 95L0 114ZM168 102L130 90L124 95L168 114Z')
    + walker(55,79,.87,p.gold) + walker(118,77,-.78,pink) + walker(93,95,-1.42,p.gold)
    + walker(70,102,1.75,pink) + walker(106,105,1,p.mid);
}

function shinjuku(p: Print) {
  const tower = path(p.ink,'M0 80V18H4V9H8V5H22V10H27V18H31V80Z')
    + path(p.mid,'M21 10L27 15V19L30 22V79H21Z')
    + line(p.gold,1.7,'M6 14V76M11 10V60M16 10V76M24 18V62')
    + line(p.ink,2,repeat(8,i=>`M3 ${20+i*7}H27`))
    + line(paper,1,'M8 10V17M18 21V52M2 26V50M29 34V66');
  const train = path(p.ink,'M0 3Q8 -2 16 0H170V23H0Z')
    + path(paper,'M2 8Q5 2 14 2H170V18H2Z')
    + path(p.mid,'M2 14H170V17H2Z')
    + path(p.ink,'M4 11L9 5H17V11Z' + repeat(12,i=>`M${22+i*13} 5h9v6h-9Z`))
    + line(p.ink,2,'M47 3V18M99 3V18M151 3V18');
  return p.skyAt(52,33,28,'rays') + p.birds(55,16) + p.skyline(95,p.mid,41)
    + path(p.ink,'M5 95V45H12V36H25V45H32V95ZM37 94Q25 42 48 31Q68 48 58 95Z')
    + line(p.light,1.6,'M42 40L59 69M38 48L56 82M37 61L52 89M54 39L37 70M58 48L40 84M60 61L45 87')
    + p.windows(11,48,3,5,p.gold)
    + group(74,4,1,1,tower) + group(117,4,1,1,tower)
    + path(p.ink,'M70 69H151V103H70ZM0 92H168V116H0Z')
    + p.windows(79,74,13,3,p.light)
    + '<g transform="translate(18 96) rotate(-6)">' + train + '</g>'
    + line(p.gold,1.7,'M0 114L168 96');
}

function shimokitazawa(p: Print) {
  const neon = '#FD687C';
  const record = circle(p.ink,0,0,32) + circle(paper,0,0,30) + circle(p.ink,0,0,27)
    + line(p.light,1.5,'M-22 -3Q-20 -20 -4 -22M-17 -2Q-15 -15 -3 -17M22 3Q20 20 4 22M17 2Q15 15 3 17')
    + circle(neon,0,0,11) + circle(paper,0,0,3);
  return p.skyAt(129,21,16,'moon') + p.skyline(102,p.mid,43)
    + line(p.ink,1.5,'M0 5Q88 34 168 8M0 16Q70 39 168 21M19 0V112M6 13H33')
    + path(p.ink,'M16 116V39H145V116ZM108 39V24H126V39Z')
    + path(p.gold,'M26 66H63V109H26ZM106 66H135V109H106Z')
    + path(neon,'M68 65H101V109H68Z')
    + path(p.ink,'M72 69H97V105H72ZM30 74H58V101H30ZM110 71H131V103H110Z')
    + path(p.light,'M74 72H95V89H74Z')
    + path(p.gold,repeat(5,i=>`M${32+i*5} 98l-2 -10h3l2 10Z`))
    + path(neon,'M24 40H141L154 61H11Z')
    + path(paper,repeat(6,i=>`M${33+i*20} 40h9l${i*4-10} 21h-11Z`))
    + repeat(13,i=>circle(i%2?paper:neon,16.5+11*i,60,5.5))
    + group(75,34,1,1,record)
    + line(p.gold,3,'M120 74V87L126 91')
    + path(neon,'M118 81Q108 86 115 90Q107 102 120 102Q134 102 125 90Q132 84 122 81Z')
    + circle(p.ink,120,92,3) + circle(p.gold,92,98,2)
    + line(p.light,1.4,'M45 112H78M88 114H131');
}

const tokyo: Record<string, Illustration> = {
  ASAKUSA: { colors: '2C2234 906073 FFBD72 F59760 FFD15D', draw: asakusa },
  SHIBUYA: { colors: '10274A 278998 91E8DB 4ECEDA FFBC35', draw: shibuya },
  SHINJUKU: { colors: '282246 A3536A F4B06B E6746A FFDC66', draw: shinjuku },
  SHIMOKITAZAWA: { colors: '131931 454989 58D9C6 343D84 FFB647', draw: shimokitazawa },
};

const views = new Map<string, Illustration>();
function view(city: string, district: string, ...drawing: Drawing) {
  views.set(city + '/' + district, landmark([city, '', ...drawing]));
}

view('Paris', 'MONTMARTRE', 'Sacré-Cœur', 'piazza', 'rose',
  'M2 80V68H7V49Q7 43 15 39Q23 43 23 49V57H27V39H32Q29 21 47 12V7H49V2H51V7H54V12Q71 20 68 39H73V57H77V49Q77 42 85 38Q94 43 94 49V68H98V80Z',
  'M36 36Q35 21 50 16Q40 22 42 36ZM34 42H66V59H34ZM11 53H20V63H11ZM80 53H90V63H80ZM25 80V72Q30 62 35 72V80ZM42 80V67Q50 51 58 67V80ZM65 80V72Q70 62 75 72V80Z',
  'M24 62L50 46L76 62ZM9 49L15 42L21 49ZM79 49L85 42L92 49Z',
  'M31 39H69M10 67H21M79 67H91M50 18V35M56 20Q63 25 62 35',
  'M39 42H42V54H39ZM48 42H52V50H48ZM58 42H61V54H58ZM47 58a3 3 0 1 1 6 0a3 3 0 1 1 -6 0');
view('New York', 'BROOKLYN', 'Brooklyn Bridge', 'river', 'coral',
  'M-12 66H112V74H-12ZM15 80V24H20V19H45V24H50V80ZM71 80V38H75V33H91V38H95V80Z',
  'M21 65V42Q21 36 25 32Q30 36 30 42V65ZM35 65V42Q35 36 39 32Q44 36 44 42V65ZM76 65V48L81 42V65ZM85 65V42L90 48V65Z',
  'M-9 61L20 24Q51 77 76 36L109 60V64L77 41Q52 82 20 30L-9 65Z',
  'M-9 69H109M18 28H46M74 39H93M7 46V65M14 41V65M52 53V65M59 53V65M66 48V65M99 54V65');
view('New York', 'MANHATTAN', 'Art Deco skyline', 'city', 'night',
  'M5 80V51H14V39H19V51H29V40H34V31H39V19H44V12H48V0H51V12H56V19H61V31H66V40H71V64H78V38L85 23L92 38V52H98V80Z',
  'M46 20H53V57H46ZM14 53H18V71H14ZM81 39H88V44H81Z',
  'M40 28H45V62H40ZM55 28H60V62H55ZM35 40H38V76H35ZM62 40H65V76H62ZM47 13H52V18H47ZM79 37L85 28L90 37Z',
  'M30 46V77M69 46V77M21 55V75M83 50V75M89 50V75M5 59H24M6 65H24M44 65H56M44 70H56M44 75H56');
view('Manila', 'BINONDO', 'Paifang arch', 'avenue', 'ember',
  'M0 29Q24 35 46 11L50 5L54 11Q76 35 100 29L88 41H78V80H68V53H32V80H22V41H12ZM3 80V60H0V54H19V60H12V80ZM88 80V60H81V54H100V60H97V80Z',
  'M29 34H71V45H29ZM23 54H27V74H23ZM73 54H77V74H73Z',
  'M8 33Q30 34 50 14Q70 34 92 33L84 37H16ZM47 40L50 37L53 40L50 43ZM34 56H41V65H34ZM59 56H66V65H59Z',
  'M6 51L17 45L23 50M77 50L83 45L94 51M13 40H88M27 49H73M39 38V42M61 38V42');
view('Manila', 'INTRAMUROS', 'Fort Santiago', 'gardens', 'gold',
  'M-6 80V52H14V43H20V31H29V27Q42 30 50 12Q58 30 71 27V31H80V43H86V52H106V80Z',
  'M36 80V62C36 40 64 40 64 62V80ZM46 32L50 26L54 32V39L50 42L46 39Z',
  'M23 41H28V77H23ZM72 41H77V77H72ZM28 32H41V36H28ZM59 32H72V36H59ZM9 56H13V66H9ZM87 56H91V66H87Z',
  'M31 76V62C31 35 69 35 69 62V76M17 45H37M63 45H83M-4 72H18M82 72H105M20 38H32M68 38H80');
view('Cebu', 'LAHUG', 'Foothills and temple', 'valley', 'jade',
  'M-20 80L10 45L24 52L58 8L90 56L106 39L123 80ZM18 78V51H15L8 43Q23 47 38 29Q53 47 68 43L61 51H58V78Z',
  'M25 55H34V72H25ZM42 55H51V72H42ZM46 30L58 15L67 28L57 23Z',
  'M13 45Q25 47 38 34Q51 47 63 45L58 50H18ZM6 78L21 68V73ZM66 67L85 54L95 67L85 61Z',
  'M20 53H56M20 76H54M37 56V70M6 60L14 52M76 61L90 47');
view('Cebu', 'PARIAN', 'Ancestral house', 'gardens', 'copper',
  'M3 39L21 14L75 10L98 38L91 42V80H12V42Z',
  'M17 44H85V58H17ZM20 68H32V76H20ZM67 68H79V76H67Z',
  'M9 37L24 17L73 13L88 37ZM40 80V69Q50 58 60 69V80Z',
  'M22 19H76M19 24H80M15 30H84M10 40H92M14 61H88M50 67V78',
  'M16 50H86V52H16Z' + repeat(8, i => `M${22+i*8} 42h2v17h-2Z`));
view('London', 'WESTMINSTER', 'Elizabeth Tower', 'river', 'dusk',
  'M-7 80V58H2V46H5V55H13V39H16V55H25V45H28V55H35V28H32L38 18H41L48 3V0H51V3L58 18H61L66 28H63V55H71V46H74V55H83V39H86V55H93V45H96V58H107V80Z',
  'M38 43a11 11 0 1 1 22 0a11 11 0 1 1 -22 0',
  'M37 26L42 20H56L61 26ZM39 58H43V78H39ZM47 58H51V78H47ZM55 58H59V78H55Z',
  'M35 30H63M36 56H62M-2 61H33M65 61H108' + repeat(6, i => `M${3+i*5} 66V77M${70+i*5} 66V77`),
  'M48 34H50V42L56 46L54 48L48 44Z');
view('Lisbon', 'ALFAMA', 'Portuguese guitar', 'city', 'azure',
  'M45 28L66 7L65 4L85 -1L94 9L85 22L80 20L58 44C75 79 14 96 8 61Q4 30 45 28Z',
  'M14 61Q8 31 47 33L73 10L78 16L53 42Q67 70 35 75Q18 78 14 61Z',
  'M17 61Q12 36 43 35L51 43Q63 68 33 72Q20 73 17 61ZM71 6L84 2L90 8L85 17Z',
  'M21 60L31 69M24 58L80 6M29 63L84 11',
  'M29 52a9 9 0 1 1 18 0a9 9 0 1 1 -18 0M20 59L23 56L33 66L30 69Z');
view('San Francisco', 'CHINATOWN', 'Dragon Gate', 'avenue', 'jade',
  'M1 43Q13 45 20 34V31H80V34Q87 45 99 43L93 51V80H87V52H77V80H66V46H34V80H23V52H13V80H7V51ZM11 15Q31 25 42 10H58Q69 25 89 15L78 32H22Z',
  'M37 31H63V40H37ZM26 48H30V76H26ZM70 48H74V76H70Z',
  'M17 21Q34 27 43 14H57Q66 27 83 21L78 27H22ZM4 46H23V49H7ZM77 46H96L93 49H77ZM44 34H56V37H44Z',
  'M22 30H78M27 44H73M13 57H22M78 57H87M38 48L33 54M62 48L67 54');
view('Kyoto', 'GION', 'Folding fan', 'valley', 'berry',
  'M-4 27Q48 -26 104 27L55 74L59 78L54 80L50 77L46 80L41 78L45 74Z',
  'M1 28Q50 -18 99 28L66 58Q50 46 34 58Z',
  'M18 19Q52 -4 82 19L61 51H39Z',
  'M49 72L8 26M50 72L26 16M50 71L50 8M50 72L74 16M51 72L92 26',
  'M13 31Q39 35 63 13Q54 26 45 30Q63 26 72 33Q48 28 36 38ZM63 39Q70 25 81 33Q75 41 63 39ZM47 69H53V74H47Z');
view('Sydney', 'BONDI', 'Surf break', 'reef', 'reef',
  'M-9 78C33 60 26 4 73 9Q94 10 100 35C76 15 51 49 86 66L109 72V83H-9Z',
  'M4 75C43 43 28 6 78 14Q90 17 93 26Q60 10 55 41Q52 70 96 72Q53 80 44 50Q35 70 4 75Z',
  'M-4 79Q25 67 53 71L65 76L45 74Z',
  'M5 69C38 46 25 6 74 5M31 68Q39 60 43 46M46 38Q53 22 62 22M48 47Q51 60 69 66',
  'M86 56L79 49L69 51L74 47L83 46L87 39L88 46L96 50L88 49L94 58L91 59Z');
const aliases = new Map([
  ['渋谷','SHIBUYA'], ['渋谷区','SHIBUYA'], ['浅草','ASAKUSA'], ['新宿','SHINJUKU'],
  ['新宿区','SHINJUKU'], ['下北沢','SHIMOKITAZAWA'],
]);

export function districtScene(city: string | undefined, district: string): Illustration | undefined {
  if (!city || !district) return;
  if (city === 'Tokyo') {
    const key = aliases.get(district) ?? district.replace(/(?: CITY|[- ]KU)$/, '');
    return Object.hasOwn(tokyo, key) ? tokyo[key] : undefined;
  }
  return views.get(city + '/' + district);
}
