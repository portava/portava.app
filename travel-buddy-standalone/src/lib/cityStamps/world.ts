import { circle, group, line, paper, path, Print, repeat } from './print.ts';

export function newYork(p: Print) {
  const { ink, mid, gold, light } = p;
  return p.skyAt(57,39,32,'rays') + p.skyline(87,mid,37)
    + path(ink,'M63 114V58H69V42H74V31H79V20H89V31H94V42H99V58H105V114Z')
    + path(light,'M69 99V60H74V44H78V34H83V99Z')
    + line(ink,2,'M84 4V22M77 50V98M80 39V98')
    + p.windows(89,45,1,10,gold) + p.windows(94,61,2,6,paper)
    + p.skyline(115,ink,38,33) + p.windows(28,87,4,4,light) + p.windows(135,93,3,3,gold)
    + path(ink,'M0 116V70L15 61L28 70V116ZM114 116V65L124 60L132 65V116Z')
    + line(gold,1.5,'M4 73V105M11 70V103M18 74V104M119 69V100M126 67V90') + p.birds(109,24);
}

export function toronto(p: Print) {
  const { ink, mid, gold, light } = p;
  return p.skyAt(101,42,31,'haze') + p.skyline(88,mid,36)
    + path(ink,'M0 94V57H20V93H25V70H38V93H116V53H129V43H143V93H149V59H168V93Z')
    + p.windows(132,47,2,6,light) + p.windows(4,63,3,4,gold)
    + path(ink,'M49 91Q59 73 59 35H65Q65 70 75 91ZM47 30Q62 25 77 30L71 38H53ZM60 32V17H64V32Z')
    + line(ink,1.6,'M62 4V25') + line(paper,1.8,'M51 32H73M62 45V80')
    + path(paper,'M66 90Q84 60 117 75L127 90Z')
    + line(mid,2,'M86 85Q96 71 112 75M98 85Q105 75 117 77')
    + p.sea(89,86) + p.sail(110,103,.79) + p.birds(21,32);
}

export function boston(p: Print) {
  const { ink, mid, gold, light } = p;
  return p.skyAt(112,41,31) + p.skyline(90,mid,34)
    + path(ink,'M0 91V68H12V55H26V78H43V91ZM40 92V48H46V39L55 22L65 39V48H71V92ZM85 92V62H103V92ZM110 92V42L130 34V92ZM137 92V55H155V92Z')
    + line(ink,1.6,'M55 14V27M149 39V60')
    + path(light,'M43 48H68V68H43ZM114 44L121 40V89H114Z')
    + circle(ink,55,58,8) + circle(paper,55,58,6) + line(ink,1.7,'M55 54V58L51 60')
    + p.windows(47,73,4,2,gold) + p.windows(140,59,3,5,light)
    + p.sea(90,101) + p.sail(31,104,.65) + p.sail(74,101,1.18) + p.birds(17,30);
}

export function sanFrancisco(p: Print) {
  const { ink, mid, gold } = p;
  return p.skyAt(100,35,29)
    + path(mid,'M0 90L21 63L59 76L82 65L104 75L168 55V116H0Z')
    + p.sea(83,94)
    + line(ink,2.6,'M0 57Q33 52 49 15Q83 102 129 36Q149 62 168 64')
    + line(ink,1,repeat(9,i=>`M${55+i*8} ${Math.round(62 - .019*(i*8-36)**2)}V74`))
    + [0,1].map(i=>group(i?129:48,i?90:97,i ? .69 : 1,i ? .69 : 1,
      path(gold, 'M-12 0L-10 -84H-5L-4 0ZM4 0L5 -84H10L12 0Z'+repeat(4,j=>`M-9 ${-78+17*j}h18v5h-18Z`))
      + line(ink,1.8,'M-12 0L-10 -84M4 0L5 -84M-9 -74H7M-9 -57H7M-9 -40H7'))).join('')
    + path(ink,'M0 63L168 76V80L0 71ZM0 86L34 98L79 116H0ZM168 88L139 106L87 116H168Z')
    + line(gold,2,'M0 64L168 76');
}

export function losAngeles(p: Print) {
  const { ink, mid, light, gold } = p;
  return p.skyAt(80,50,43,'haze')
    + path(mid,'M0 70L35 52L90 75L133 50L168 64V116H0Z')
    + p.skyline(94,ink,29)
    + path(ink,'M0 89H168V116H0ZM83 94V52H88V46H95V52H100V94Z')
    + p.windows(86,55,3,5,gold)
    + path(light,'M78 88H91L146 116H20Z') + path(ink,'M80 88H89L132 116H32Z')
    + line(gold,2,'M84 93V96M84 102V110')
    + p.palm(2,109,1.22) + p.palm(45,95,.6) + p.palm(166,112,-1.17) + p.palm(130,96,-.55);
}

export function mexicoCity(p: Print) {
  const { ink, mid, gold, light } = p;
  return p.skyAt(84,37,33,'rays') + path(mid,'M0 72L16 54L39 61L70 46L91 74L129 49L168 67V104H0Z')
    + p.skyline(99,ink,24) + path(ink,'M0 97H168V116H0Z')
    + path(gold,'M48 107H120V101H110V95H101V87H92V49H96V44H72V49H76V87H67V95H58V101H48Z')
    + path(ink,'M74 41L80 29L51 14Q73 14 83 25Q92 14 116 12L89 31L95 41Z')
    + circle(ink,85,21,4)
    + path(ink,'M83 88V51H89V88ZM72 96H97V99H72Z')
    + line(paper,1.6,'M70 46H98M80 54V85M55 104H113')
    + p.windows(23,89,3,2,light) + p.windows(131,83,4,2,light);
}

export function rio(p: Print) {
  const { ink, mid, light } = p;
  return p.skyAt(114,43,31,'rays')
    + path(mid,'M0 86L0 44L47 71L77 61L122 86ZM82 89Q98 83 107 62C125 21 137 72 153 89Z')
    + p.sea(87,102) + p.sail(111,96,.42)
    + path(ink,'M0 116V81L31 72L44 63L71 65L87 86L115 112L168 108V116ZM41 68L49 36L21 32V26L48 27L57 24L66 27L93 26V32L65 36L73 68Z')
    + circle(ink,57,19,6) + path(light,'M47 64L54 36L51 64ZM60 63L61 40L64 63Z')
    + p.palm(169,116,-.62);
}

export function sydney(p: Print) {
  const { ink, mid, light, gold } = p;
  return p.skyAt(103,38,28)
    + line(mid,6,'M-16 75Q43 -15 111 79') + line(mid,1.5,repeat(13,i=>`M${i*8} ${Math.round(29 + .014*(i*8-45)**2)}V78`))
    + path(mid,'M0 68H168V74H0ZM12 90V39H23V90ZM93 90V39H104V90Z')
    + path(ink,'M18 90H157L140 98H26Z')
    + path(paper,'M53 89Q50 74 29 58Q60 57 73 74Q67 53 45 31Q90 37 99 69Q102 55 142 44L116 77Q136 65 157 70L139 89Z')
    + path(light,'M62 89Q61 63 47 61Q71 64 87 89ZM93 85Q92 50 65 40Q92 48 99 68ZM109 78L130 54L116 78Z')
    + line(ink,1.5,'M73 74L86 89M99 69L95 88M116 77L109 89')
    + p.sea(95,92) + p.sail(24,101,.65) + p.birds(121,18);
}

export function dubai(p: Print) {
  const { ink, mid, light, gold } = p;
  return p.skyAt(48,48,35,'haze') + p.skyline(99,mid,51)
    + path(ink,'M65 99V82H71V64H75V47H80V29H84L87 3L89 38H93V57H97V76H101V99ZM25 99V51L36 43V99ZM117 99V70L128 53V99ZM137 99V36L151 49V99Z')
    + path(paper,'M78 91L84 28V91ZM141 49L145 60V92H141Z')
    + line(gold,1.4,repeat(8,i=>`M86 ${48+i*6}h${5+i}`))
    + path(light,'M0 89Q42 87 75 102Q117 89 168 97V116H0Z')
    + path(ink,'M0 96Q42 92 96 115Q133 94 168 106V116H0Z');
}

export function cairo(p: Print) {
  const { ink, mid, light, gold } = p;
  return p.skyAt(118,36,28,'rays')
    + path(mid,'M67 88L121 44L168 89Z')
    + path(light,'M0 88L65 22L137 88Z') + path(ink,'M65 22L137 88H49Z')
    + path(mid,'M0 88Q70 81 168 87V116H0Z')
    + path(gold,'M0 94Q51 83 168 98Q85 91 27 110H0Z')
    + path(ink,'M0 103Q26 97 98 111L168 97V116H0Z') + p.palm(173,115,-.77) + p.birds(16,26);
}

export function seattle(p: Print) {
  const { ink, mid, light } = p;
  return p.skyAt(121,32,23)
    + path(mid,'M0 80L42 48L77 66L110 40L168 78V112H0Z')
    + path(paper,'M78 66L110 40L136 57L115 51L110 55L105 50Z')
    + path(ink,'M36 108Q56 74 48 43L29 35L46 29L52 25L55 6L58 25L66 29L83 35L62 43Q56 74 74 108H66L55 66L44 108Z')
    + line(light,2,'M37 35H74M44 39H66M55 42V65')
    + p.skyline(116,ink,38) + p.windows(119,87,5,4,paper) + p.windows(12,96,4,3,light);
}

export function vancouver(p: Print) {
  const { ink, mid, light } = p;
  return p.skyAt(54,38,26,'rays')
    + path(mid,'M0 68L43 23L75 56L105 17L147 57L168 42V103H0Z')
    + path(paper,'M24 43L43 23L58 39L44 32L38 37L38 33ZM80 49L105 17L129 40L106 28L99 36L98 31Z')
    + p.skyline(86,ink,23)
    + path(paper,repeat(5,i=>`M${33+i*18} 87l18 -30v30Z`))
    + line(light,1.6,repeat(5,i=>`M${36+i*18} 84l14 -24`))
    + p.sea(87,63) + p.sail(91,102,.61)
    + [0,1,2].map(i=>group(7+11*i,110,1,1-i*.17,path(ink,'M-12 5L-4 -15H-9L-3 -30H-6L0 -58L6 -30H3L9 -15H4L12 5Z'))).join('');
}

export function chicago(p: Print) {
  const { ink, mid, gold } = p;
  return p.skyAt(99,44,26,'moon') + p.skyline(88,mid,37)
    + path(ink,'M25 91V52H31V37H38V21H50V31H57V48H62V91ZM110 91L118 33H132L139 91Z')
    + line(ink,1.8,'M39 8V26M49 8V26M119 21V37M130 21V37')
    + line(gold,1.6,'M42 28V68M47 28V68M35 44V65M53 40V65M118 38L131 50H117L133 66H115L135 84M130 38L118 50L133 66L113 83')
    + p.sea(87,92)
    + path(ink, 'M0 79H168V91H160Q127 79 89 92V100H78V92Q45 79 10 91H0Z')
    + line(gold,2,'M0 78H168') + p.sail(53,104,.61);
}

export function berlin(p: Print) {
  const { ink, mid, gold, light } = p;
  return p.skyAt(57,40,29,'haze') + p.skyline(95,mid,26)
    + line(ink,3,'M141 7V91') + circle(ink,141,33,9) + line(light,1.5,'M134 34H148')
    + path(ink,'M12 57H136L129 63H20ZM22 46H127V57H22ZM43 41H105V47H43ZM0 98H168V116H0Z'
      + repeat(6,i=>`M${24+i*18} 60h10v40h-10Z`))
    + path(light,repeat(6,i=>`M${25+i*18} 64h3v32h-3Z`))
    + line(gold,1.6,'M19 56H129M17 99H135M31 51H118')
    + path(ink,'M63 43L50 30L70 35L75 22L80 35L100 30L86 43Z')
    + circle(ink,75,23,4);
}

export function mumbai(p: Print) {
  const { ink, mid, light, gold } = p;
  return p.skyAt(115,40,31,'rays') + p.skyline(89,mid,29)
    + path(ink,'M22 95V52H46V35H120V52H146V95Z')
    + path(light,'M27 91V56H50V41H116V56H141V91Z')
    + path(ink,'M62 96V73Q62 61 83 48Q104 61 104 73V96ZM30 96V72Q35 57 43 72V96ZM123 96V72Q130 57 136 72V96Z')
    + [22,47,118,143].map(x=>group(x,91,1,1,path(ink,'M-5 2V-52H5V2ZM-9 -50Q-9 -62 0 -67Q9 -62 9 -50Z')
      + line(gold,1.6,'M-7 -49H7M0 -42V-10'))).join('')
    + p.sea(94,83) + p.sail(80,105,.44) + p.birds(54,17);
}
