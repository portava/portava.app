import { circle, group, line, paper, path, Print, repeat } from './print.ts';

// Scenes are built in printing order, from sky to foreground.
export function cebu(p: Print) {
  const { ink, mid, light, gold } = p;
  return p.skyAt(113, 39, 24, 'rays')
    + path(mid, 'M0 77L22 62L39 69L54 65L74 76L97 64L113 70L144 57L168 67V95H0Z')
    + p.sea(82, 111)
    + line(paper, 1.25, [60, 130].map(x => repeat(6, i => `M${x} ${26 + i * 5}L${x - 35 + i * 5} 65M${x} ${26 + i * 5}L${x + 35 - i * 5} 65`)).join(''))
    + path(ink, 'M0 64H168V69H0ZM56 86L59 20H61L64 86H61L60 69L59 86ZM126 86L129 20H131L134 86H131L130 69L129 86Z')
    + line(gold, 1.8, 'M55 26H65M125 26H135M0 63H168')
    + path(light, 'M48 99H104L96 104H56Z')
    + path(ink, 'M45 97H104L98 101H51ZM60 95L65 89H89L93 95Z')
    + line(paper, 1.6, 'M41 107H96M53 105L62 99M82 99L90 105M63 96H91')
    + p.palm(-3, 116, 1.1) + p.palm(170, 116, -.51);
}

export function manila(p: Print) {
  const { ink, mid, light, gold } = p;
  return p.skyAt(52, 43, 31) + p.skyline(91, mid, 24)
    + path(ink, 'M20 107V64H150V107ZM73 71V48Q74 32 96 23Q117 32 118 48V71Z')
    + path(mid, 'M76 48Q78 33 95 26L91 48ZM94 48L97 26Q106 32 108 48Z')
    + line(ink, 2, 'M96 25V12M92 16H100')
    + path(light, 'M75 51H117V65H75Z')
    + p.windows(79, 54, 6, 1, ink, 6)
    + path(paper, 'M28 104V57H57V104ZM32 56V40H53V56ZM36 38V27L42 19L49 27V38ZM62 106V73L95 54L128 73V106Z')
    + path(ink, 'M30 39L42 25L55 39ZM28 55H57V59H28ZM24 70H60V73H24ZM57 74L95 49L133 74H123L95 57L67 74ZM62 77H128V80H62Z')
    + circle(ink, 95, 68, 6) + circle(gold, 95, 68, 3)
    + path(ink, repeat(3, i => `M${69 + i * 20} 106v-14a6 6 0 0 1 12 0v14Z`)
      + 'M38 54V47A4 4 0 0 1 46 47V54ZM38 96V82A4 4 0 0 1 46 82V96ZM0 101Q19 93 59 105H140Q160 91 168 95V116H0Z')
    + p.palm(171, 116, -.87) + p.birds(112, 20);
}

export function davao(p: Print) {
  const { ink, mid, light } = p;
  return p.skyAt(107, 45, 31, 'rays')
    + path(mid, 'M0 85L38 56L53 59L82 35L94 37L105 47L115 50L168 82V116H0Z')
    + path(ink, 'M0 88L58 59L82 35L70 60L88 50L60 74L103 55L135 77L168 63V116H0Z')
    + path(light, 'M0 96Q50 67 95 86T168 82V116H0Z')
    + path(mid, 'M0 101Q44 80 96 94T168 89V116H0Z')
    + path(ink, 'M0 106Q77 92 168 110V116H0ZM17 14L39 19L61 34Q82 22 113 10L126 9L101 21L114 18L90 29L104 27L80 37L69 46L60 45L51 39L35 34L45 33L23 24L39 27Z')
    + path(paper, 'M51 34Q63 28 69 34L64 35L60 41Z') + p.palm(165, 116, -.61);
}

export function tokyo(p: Print) {
  const { ink, mid, light, gold } = p;
  return p.skyAt(53, 41, 30)
    + p.skyline(99, mid, 24)
    + path(ink, 'M26 94Q44 78 48 27H51Q55 78 73 94H63Q50 68 36 94ZM42 56H58V61H42ZM46 35H54V40H46Z')
    + line(ink, 1.7, 'M49.5 13V34') + line(paper, 1.3, 'M45 44H54M43 53H56M42 67L56 61M58 67L43 61')
    + line(ink, 2, 'M113 6V31M111 13H115M110 17H116M109 21H117')
    + repeat(5, i => group(113, 27 + i * 14, 1 + i * .22, 1,
      path(gold, 'M-11 8H11V20H-11Z') + path(ink, 'M-23 7Q-11 8 0 -4Q11 8 23 7L17 12H-17ZM-12 13H12V17H-12Z')
      + path(paper, 'M-7 13H-3V16H-7ZM3 13H7V16H3Z')))
    + path(ink, 'M0 96L40 91L70 98L118 94L168 88V116H0ZM0 26L12 50L34 61L17 58L24 80L0 64Z')
    + path(light, 'M0 109L70 97L128 101L80 102L53 108L90 116H0Z')
    + [[2,31],[11,42],[22,49],[35,54],[8,60],[162,89],[150,95],[163,103]].map(([x,y]) =>
      circle('#FFB3B0', x,y,7) + circle(paper,x+2,y-3,3)).join('');
}

export function bangkok(p: Print) {
  const { ink, mid, light, gold } = p;
  const prang = (x: number, h: number) => group(x, 87, h, h,
    path(ink,'M-24 0V-6H-21V-13L-17 -15V-24H-13V-32H-10L-8 -47L-5 -54L-3 -68L0 -85L3 -68L5 -54L8 -47L10 -32H13V-24H17V-15L21 -13V-6H24V0Z')
    + path(light,'M-17 -7L-11 -14L-5 -37L0 -66V-7ZM4 -32L11 -12L7 -14Z')
    + line(gold,1.8,'M-16 -16H16M-13 -25H13M-10 -33H10M-7 -44H7M-5 -53H5M-3 -65H3'));
  return p.skyAt(48,41,29,'rays') + p.skyline(86,mid,23)
    + prang(26,.48) + prang(51,.64) + prang(111,.62) + prang(139,.49) + prang(80,.98)
    + p.sea(87,46) + p.birds(106,19)
    + path(ink,'M30 97Q88 105 136 94L129 102L70 108L42 104ZM63 96L74 90H102L112 95Z')
    + line(paper,1.5,'M68 98H107M131 98L144 86M41 105H20');
}

export function bali(p: Print) {
  const { ink, mid, light, gold } = p;
  const gate = group(0,0,1,1, path(ink,'M0 116V91L22 83V72H29V62H37L32 54L42 55V42L48 40V32L55 30L54 22L66 9V91H73V102H85V116Z')
    + path(mid,'M26 89H59V40L54 48V63L38 67L36 79L26 82Z')
    + line(gold,2,'M47 45H61M40 60H61M29 76H60M12 93H63M42 103H71'));
  return p.skyAt(84,44,28,'haze')
    + path(mid,'M0 85L42 71L63 72L88 57L132 83L168 72V116H0Z')
    + path(light,'M0 101Q54 69 121 82L168 103V116H0Z')
    + gate + group(168,0,-1,1,gate)
    + path(ink,'M0 93H168V116H0Z')
    + path(light,'M67 96H101L104 99H64ZM59 103H109L114 106H54ZM50 111H118L126 115H42Z')
    + p.palm(-1,104,.91) + p.palm(170,93,-.85);
}

export function singapore(p: Print) {
  const { ink, mid, light, gold } = p;
  return p.skyAt(123,38,26,'moon') + p.skyline(89,mid,29)
    + repeat(3, i => group(31+i*31,0,1,1,
      path(ink,'M0 89L10 34H27L22 89H15L15 58L7 89Z')
      + path(light,'M5 84L11 36H15Z') + p.windows(17,42,2,7,gold,4)))
    + path(ink,'M22 30Q78 29 135 23Q132 31 122 35L38 40Q25 38 22 30Z')
    + line(paper,2,'M23 29L135 22')
    + path(paper,'M106 84Q109 72 123 73L127 57L138 69L152 59L151 72L167 73L153 88Z')
    + p.sea(89,123) + path(ink,'M0 112L92 107L128 114L168 107V116H0Z');
}

export function seoul(p: Print) {
  const { ink, mid, gold } = p;
  return p.skyAt(53,39,28)
    + path(mid,'M0 80L27 51L42 62L61 48L88 72L123 41L168 79V116H0Z')
    + path(ink,'M120 55L122 24H126L129 55ZM118 24L115 18H132L129 24Z') + line(ink,2,'M124 6V20')
    + path(paper,'M0 91H168V116H0ZM31 76H137V103H31Z')
    + [0,1].map(i => group(84, i ? 65:44, i ? 1.15:.87,1,
      path(gold,'M-42 0H42V20H-42Z') + path(ink,'M-60 -6Q-44 0 -31 -15H31Q44 0 60 -6L47 5H-47ZM-44 8H44V14H-44Z')
      + path(paper,repeat(8,j=>`M${-38+10*j} 8h4v6h-4Z`)))).join('')
    + path(ink,'M0 104H168V116H0Z'+ repeat(3,i=>`M${46+i*30} 104v-9a8 8 0 0 1 16 0v9Z`));
}

export function saigon(p: Print) {
  const { ink, mid, light } = p;
  return p.skyAt(103,42,31,'haze') + p.skyline(91,mid,36)
    + path(ink,'M47 92Q53 56 46 21Q49 10 71 9L78 90ZM93 89V49H101V43H114V89ZM119 89V63H135V89Z')
    + path(light,'M50 21L67 14L53 78ZM56 80L69 19V74Z')
    + path(ink,'M55 40Q90 28 93 36Q94 41 70 47Z')
    + line(paper,1.4,'M55 40Q79 33 91 35M50 28L70 21M53 56L69 49')
    + p.windows(97,54,3,5) + p.sea(90,98) + p.palm(168,114,-.89) + p.sail(12,100,.47);
}

export function taipei(p: Print) {
  const { ink, mid, light } = p;
  return p.skyAt(49,47,32,'rays') + path(mid,'M0 79Q32 38 98 78L137 53L168 70V116H0Z')
    + line(ink,2,'M95 4V23') + path(ink,'M89 29V17H101V29ZM83 99L87 76H103L108 99Z')
    + repeat(8, i=>group(95,21 + 8*i,1,1,path(ink,'M-13 0H13L10 8H-10Z')+path(light,'M-11 1H-4V7H-9Z')+line(paper,.9,'M-12 0H12')))
    + p.skyline(115,ink,31) + p.birds(121,26);
}

export function kualaLumpur(p: Print) {
  const { ink, mid, light, gold } = p;
  return p.skyAt(85,51,32,'moon') + p.skyline(94,mid,29)
    + path(ink,'M61 57H107V63H61ZM65 77L84 61L103 77V81L84 66L65 81Z')
    + [60,108].map(x=>group(x,0,1,1,
      path(ink,'M-16 107V59H-13V42H-9V34H-6V23L-3 19L0 4L3 19L6 23V34H9V42H13V59H16V107Z')
      + path(light,'M-10 91L-5 36L-2 24V91Z') + line(paper,1.3,repeat(14,i=>`M${-Math.min(14,4+i)} ${26+i*5}h${2*Math.min(14,4+i)}`)))).join('')
    + path(ink,'M0 84L34 95L85 101L137 96L168 82V116H0Z') + line(gold,1.7,'M67 59H102');
}

export function kyoto(p: Print) {
  const { ink, mid, light, gold } = p;
  return p.skyAt(97,44,32) + path(mid,'M0 80L38 47L92 76L146 45L168 62V116H0Z')
    + path(ink,'M0 94Q73 79 168 91V116H0Z')
    + path(light,'M77 81H96L128 116H39Z')
    + [0.34,.61,1].map(s=>group(84,94+11*s,s,s,
      path(gold,'M-41 0L-38 -75H-29L-32 0ZM41 0L38 -75H29L32 0ZM-53 -54H53V-48H-53ZM-4 -69H4V-53H-4Z')
      + path(ink,'M-66 -80Q0 -69 66 -80L57 -68Q0 -61 -57 -68ZM-44 0V-17H-30V0ZM30 0V-17H44V0Z')
      + line(gold,4,'M-55 -66Q0 -61 55 -66'))).join('') + p.birds(18,18);
}

export function daNang(p: Print) {
  const { ink, mid, gold } = p;
  return p.skyAt(116,37,30,'haze') + p.skyline(85,mid,41) + p.sea(84,115)
    + path(ink,'M0 71H168V77H0ZM28 89V74H36V89ZM79 89V74H87V89ZM130 89V74H138V89Z')
    + line(ink,9,'M-4 62Q13 40 32 70Q58 20 84 69Q111 35 138 59L145 39')
    + line(gold,6,'M-4 61Q13 39 32 69Q58 19 84 68Q111 34 138 58L145 38')
    + path(gold,'M139 47L128 33L136 34L132 22L143 30L150 18L150 32L163 36L161 43L150 43L162 47L143 49Z')
    + circle(ink,148,36,2) + line(paper,1.5,'M0 72H168') + p.sail(43,99,.6);
}

export function hongKong(p: Print) {
  const { ink, mid, light, gold } = p;
  return p.skyAt(47,42,32,'moon')
    + path(mid,'M0 67L48 44L65 54L104 30L168 48V86H0Z')
    + p.skyline(91,ink,35)
    + path(ink,'M73 87V26L95 46V87ZM123 87V22L129 14H135L140 22V87Z')
    + line(light,1.5,'M76 32L93 47L76 64L93 82M77 43L92 63M127 25V68M132 25V71M137 25V65')
    + p.sea(85,40) + path(gold,'M43 87L51 37Q20 43 20 87ZM51 87L57 47Q83 62 76 87ZM79 86L82 62Q99 72 100 86Z')
    + line(ink,1.7,'M22 74H46M24 63H48M31 52H49M55 65H73M54 76H76M19 88H100')
    + path(ink,'M10 87Q55 99 111 89L94 103H33Z');
}

export function osaka(p: Print) {
  const { ink, mid, gold, light } = p;
  return p.skyAt(122,42,31,'rays') + p.skyline(100,mid,34)
    + repeat(4,i=>group(84,19+i*20,.49+i*.2,1,
      path(paper,'M-44 5H44V24H-44Z')
      + path(ink,'M-58 4L-39 1L-21 -10H21L39 1L58 4L48 9H-48ZM-19 14L0 1L19 14H9L0 8L-9 14Z')
      + p.windows(-38,14,5,1,mid) + p.windows(17,14,5,1,mid)))
    + path(ink,'M0 102L28 96H140L168 102V116H0Z')
    + line(gold,2,'M71 9L66 5M97 9L102 5M37 100H131')
    + path(light,'M0 91Q17 86 16 96Q45 83 53 116H0ZM168 85Q142 77 142 92Q120 84 113 116H168Z');
}

export function shanghai(p: Print) {
  const { ink, mid, gold, light } = p;
  return p.skyAt(79,37,27,'haze') + p.skyline(91,mid,37)
    + path(ink,'M86 92V38H105V92ZM112 92Q117 63 108 26L123 13Q138 47 132 92Z')
    + path(light,'M90 42H101L98 52H92ZM114 27L121 20Q134 63 119 85Z')
    + line(ink,4,'M23 92L41 61V20M41 61V92M41 61L58 92')
    + line(ink,1.7,'M41 6V23')
    + circle(ink,41,63,16) + circle(gold,41,63,13) + circle(ink,41,29,10) + circle(gold,41,29,7)
    + line(ink,2,'M26 64H57M31 30H51') + p.sea(91,50) + p.sail(117,101,.65);
}
