import { circle, group, line, paper, path, Print, repeat } from './print.ts';

export function paris(p: Print) {
  const { ink, mid, gold, light } = p;
  return p.skyAt(54, 46, 32, 'haze') + p.skyline(95, mid, 22)
    + path(ink,'M0 91H168V116H0Z')
    + p.sea(96,67)
    + path(ink,'M85 9H89L91 37Q95 70 125 97H108C97 73 77 73 66 97H49Q79 70 83 37ZM81 27H93V31H81ZM74 55H100V60H74ZM63 73H111V78H63Z')
    + path(light,'M87 40L90 54H84ZM82 61H92L97 72H77Z')
    + line(ink,1.5,'M87 3V12M82 61L97 72M92 61L77 72')
    + line(gold,1.4,'M65 75H109M76 57H98M83 29H91')
    + path(ink, 'M0 40Q27 35 22 61Q43 55 37 76L17 83L14 99H0ZM168 48Q146 45 143 66Q121 61 124 84L143 87L146 101H168Z')
    + p.birds(113,24);
}

export function london(p: Print) {
  const { ink, mid, gold, light } = p;
  return p.skyAt(114,45,29,'haze') + p.skyline(88, mid, 19)
    + circle(ink,112,58,27) + circle(light,112,58,24)
    + line(mid,1,repeat(12,i=>`M112 58L${112+Math.round(25*Math.cos(i*Math.PI/6))} ${58+Math.round(25*Math.sin(i*Math.PI/6))}`))
    + line(ink,3,'M100 87L112 58L124 87')
    + path(ink,'M0 67L9 72L12 62L15 73H71L75 65L79 76H145L154 65L161 77L168 76V92H0ZM32 89V38L38 31L45 6L52 31L58 38V89Z')
    + path(gold,'M35 40H55V88H35ZM40 31L45 18L47 31Z')
    + circle(ink,45,51,9) + circle(paper,45,51,7) + line(ink,1.7,'M45 46V51L49 53M30 61H60M39 65V86M45 65V86M51 65V86')
    + p.windows(75,79,10,1,gold,7) + p.sea(92,107)
    + path('#BC3832','M81 107V90H132L137 96V108H81Z')
    + p.windows(85,92,9,2,paper,5.3)
    + path(ink,'M0 106H168V116H0Z');
}

export function barcelona(p: Print) {
  const { ink, mid, light, gold } = p;
  const spire = (x: number, height: number, c: string) =>
    group(x,95,1,height,path(c,'M-10 0Q-7 -69 0 -79Q7 -69 10 0Z') + circle(c,0,-81,3)
      + line(gold,1.8,'M-2 -54V-40M2 -54V-40M-4 -33V-17M3 -33V-17'));
  return p.skyAt(57,38,33,'rays') + path(mid,'M0 84L37 60L95 81L151 59L168 65V116H0Z')
    + spire(83,1.06,mid)
    + spire(47,.76,ink) + spire(65,.9,ink) + spire(101,.9,ink) + spire(119,.76,ink)
    + path(ink,'M31 99L42 64L53 94L83 43L113 94L126 61L137 99Z')
    + path(light,'M70 96Q69 79 83 69Q97 79 96 96Z') + circle(gold,83,61,4)
    + path(ink,'M0 88Q23 76 69 99T168 78V116H0Z')
    + line(gold,3,'M0 96Q18 85 65 105T168 87') + p.palm(170,109,-.83);
}

export function lisbon(p: Print) {
  const { ink, mid, light, gold } = p;
  return p.skyAt(127,39,27)
    + path(mid,'M0 26L54 51V99L0 116ZM168 38L117 58V97L168 112Z')
    + p.windows(8,50,4,5,paper,10,9) + p.windows(135,58,3,4,light,11,10)
    + path(ink,'M0 107L61 86H110L168 106V116H0Z')
    + line(paper,2,'M33 116L82 85M136 116L94 85')
    + line(ink,1.6,'M0 10L168 24M0 27L168 2M59 45L77 17L97 46')
    + path(ink,'M46 100V47Q46 36 58 36H110Q122 36 122 47V100L113 106H55Z')
    + path(gold,'M50 91V48H118V91Q90 103 50 91Z')
    + path(ink,repeat(3,i=>`M${54+i*21} 52h18v20h-18Z`))
    + path(paper,repeat(3,i=>`M${56+i*21} 54h13l-13 13Z`))
    + line(paper,2,'M57 40H111M51 76H117M52 90Q85 98 117 90')
    + circle(ink,84,85,7) + circle(paper,84,85,5);
}

export function istanbul(p: Print) {
  const { ink, mid, light } = p;
  return p.skyAt(113,36,25, 'moon') + p.skyline(87,mid,24)
    + path(ink,'M36 93V69Q37 55 51 55Q57 32 81 32Q105 32 111 55Q126 55 127 69V93Z')
    + path(light,'M58 54Q60 36 82 35Q71 40 72 54ZM40 70Q44 57 58 58L52 70Z')
    + line(ink,2,'M81 25V36')
    + [18,39,124,147].map((x,i)=>group(x,90,1,i === 0 || i === 3 ? .79 : 1,
      path(ink,'M-4 0L-2 -63L0 -82L2 -63L4 0ZM-5 -48H5V-44H-5ZM-5 -31H5V-27H-5Z'))).join('')
    + p.windows(48,73,11,1,light,6.4) + p.sea(89,117) + p.sail(20,100,.55);
}

export function rome(p: Print) {
  const { ink, mid, light, gold } = p;
  return p.skyAt(114,44,34,'rays') + p.skyline(93,mid,24)
    + path(ink, 'M12 102V42Q42 21 97 27L97 41L112 44L112 56L152 65V102Z')
    + path(light,'M16 91V46Q47 27 93 31V91ZM95 92V47L109 49V60L148 69V92Z')
    + path(ink,repeat(3,j=>repeat(j===0?6:j===1?7:10,i=>{
      const x=21+i*12.6, y=Math.round(56+j*18+((x-79)**2)/350);
      return `M${x} ${y}v-10a4 4 0 0 1 8 0v10Z`;
    })))
    + line(mid,2,'M17 68Q55 53 93 58M17 83Q79 69 146 80')
    + path(ink,'M0 93L122 92L168 84V116H0ZM8 90Q-3 48 10 23Q22 53 12 90ZM158 99Q143 62 157 30Q169 66 161 99Z')
    + path(gold,'M0 100L90 98L161 112L74 103L0 108Z') + p.birds(55,15);
}

export function amsterdam(p: Print) {
  const { ink, mid, light, gold } = p;
  return p.skyAt(104,35,25)
    + repeat(6,i=>group(1+i*28,86,1,[.69,.92,.8,.59,.71,.94][i],
      path(i%2 ? ink : mid, i%3 ? 'M0 0V-61H4V-65H8V-73H18V-65H22V-61H26V0Z' : 'M0 0V-59L13 -78L26 -59V0Z')
      + p.windows(5,-53,3,4,i%2 ? gold : paper,7,12)
      + path(light,'M10 -3V-15H16V-3ZM11 -60V-65H15V-60Z')))
    + p.sea(87,97) + path(ink,'M0 78Q81 69 168 78V110H143Q137 82 84 82Q30 82 23 110H0Z')
    + line(paper,2,'M0 76Q84 66 168 76') + p.birds(83,13);
}

export function reykjavik(p: Print) {
  const { ink, mid, light, gold } = p;
  return p.skyAt(127,27,13,'moon')
    + line(gold,7,'M-5 44Q27 7 72 26T175 5',.7)
    + line(light,3,'M0 56Q28 15 76 36T172 18')
    + path(mid,'M0 79L34 44L67 72L122 48L168 72V116H0Z')
    + path(paper,'M15 64L34 44L45 56L34 51ZM99 58L122 48L142 59L122 54Z')
    + path(ink,'M0 93L62 83L168 90V116H0Z')
    + path(paper,'M71 98V42L83 9L95 42V98Z' + repeat(8,i=>`M${67-i*4} 97V${44+i*6}h3V97ZM${96+i*4} 97V${44+i*6}h3V97Z`))
    + circle(ink,83,43,5) + line(ink,3,'M79 54V79M87 54V79M83 86V98')
    + path(light,'M0 107L95 101L168 110V116H0Z');
}

export function venice(p: Print) {
  const { ink, mid, gold, light } = p;
  return p.skyAt(58,39,26,'haze') + p.skyline(84,mid,20)
    + path(ink,'M0 83V56H31V83ZM48 83V64Q48 51 63 48Q75 53 76 64V83ZM105 83V31L114 8L123 31V83ZM129 83V53H168V83Z')
    + path(light,'M106 41V32H122V41ZM107 81V45H113V81Z') + p.windows(109,34,3,1,ink,4) + p.windows(135,61,5,3,gold)
    + p.sea(82,54)
    + path(ink,'M13 91Q63 108 126 95L144 83L136 97Q109 111 40 105ZM98 98L101 79H106L110 99Z')
    + circle(ink,104,76,4) + line(ink,2,'M90 107L113 72');
}
