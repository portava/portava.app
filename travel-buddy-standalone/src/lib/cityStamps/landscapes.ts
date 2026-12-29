import { circle, group, line, paper, path, Print, randomSeries, repeat } from './print.ts';

// An illustrative setting for cities without a dedicated landmark. No
// coordinates, user history or country inference are needed to place a scene.
const settings = {
  coast: 'PATTAYA|PHUKET|PENANG|GEORGE TOWN|ILOILO|HONOLULU|CHENNAI|COLOMBO|MIAMI|FORTALEZA|RECIFE|SALVADOR|HAVANA|SAN JUAN|SANTO DOMINGO|CARTAGENA|DAR ES SALAAM|MOMBASA|ACCRA|LUANDA|CANCUN|PANAMA CITY|BORACAY|EL NIDO|PUERTO PRINCESA|SIARGAO|PALAWAN|PHU QUOC|KOH SAMUI',
  port: 'BUSAN|FUKUOKA|INCHEON|HIROSHIMA|KARACHI|BEIRUT|TEL AVIV|COPENHAGEN|STOCKHOLM|HELSINKI|OSLO|TAMPERE|AUCKLAND|MELBOURNE|PERTH|BRISBANE|MONTEVIDEO|DAKAR|CAPE TOWN|MALMO|AARHUS|GOTHENBURG|GOTEBORG|ODESA|ODESSA|PORTO|GUAYAQUIL|GUANGZHOU|JOHOR BAHRU|SURABAYA|JAKARTA|MAPUTO|LAGOS|DOUALA|ABIDJAN|LIMA',
  highlands: 'POKHARA|CHIANG MAI|BANDUNG|CHENGDU|SAPPORO|KATHMANDU|ISLAMABAD|TEHRAN|KIGALI|ADDIS ABABA|ALMATY|DENVER|BOGOTA|SANTIAGO|CARACAS|LA PAZ|MEDELLIN|QUITO|COCHABAMBA|CALI|BISHKEK|DUSHANBE|TBILISI|YEREVAN|LJUBLJANA|SOFIA|SARAJEVO|TIRANA|GENEVA|ZURICH|PUNE|BAGUIO|GUATEMALA CITY|BANFF|INNSBRUCK|GRINDELWALD|CHAMONIX|INTERLAKEN|LUCERNE',
  terraces: 'UBUD|KUMASI|KAMPALA|HARARE|LUSAKA|NAIROBI|BELO HORIZONTE|CURITIBA|MANAGUA|MEDAN|HANGZHOU|HUE|SAPA',
  tiled: 'MARRAKECH|DOHA|RIYADH|MUSCAT|ABU DHABI|AMMAN|TUNIS|JEDDAH|ALGIERS|CASABLANCA|BAGHDAD|ASHGABAT|KHARTOUM|KUWAIT CITY|LAHORE|DELHI|NEW DELHI|HYDERABAD|AHMEDABAD|TASHKENT|JAIPUR|AGRA|FEZ',
  rooftops: 'ATHENS|BUENOS AIRES|EDINBURGH|MUNICH|BRUSSELS|PRAGUE|RIGA|MONTREAL|TALLINN|VIENNA|VILNIUS|FLORENCE|MILAN|DUBLIN|TARTU|TURKU|KAUNAS|CHISINAU|KRAKOW|LVIV|GDANSK|LODZ|GUADALAJARA|BRATISLAVA|ZAGREB|LYON|NICE|BRUGES|NAPLES|VERONA|VALENCIA|MADRID|MALAGA|SEVILLE|GRANADA|MARSEILLE',
  river: 'PORTLAND|BUDAPEST|BELGRADE|KYIV|KIEV|SKOPJE|BAKU|COLOGNE|KOLN|DUSSELDORF|FRANKFURT|HANOI|WUHAN|CHONGQING|NANJING|TIANJIN|KOLKATA|CALCUTTA|YANGON|VIENTIANE|PHNOM PENH|DHAKA|AUSTIN|MINNEAPOLIS|PORTO ALEGRE|ASUNCION|WARSAW|WASHINGTON DC|WASHINGTON D.C.|ASTANA|NUR-SULTAN|BARRANQUILLA|PITTSBURGH',
} as const;

const cities = new Map<string, keyof typeof settings>();
for (const key of Object.keys(settings) as (keyof typeof settings)[]) {
  for (const city of settings[key].split('|')) cities.set(city, key);
}

export function cityLandscape(p: Print, name: string): string | null {
  const { ink, mid, gold, light } = p;
  const rnd = randomSeries(p.seed);
  const x = 30 + rnd(108);
  const sky = p.skyAt(x, 26 + rnd(26), 19 + rnd(16), (['rays','sun','haze','moon'] as const)[rnd(4)]);
  const hills = path(mid, `M0 80Q${rnd(80)} ${14+rnd(46)} 90 69T168 ${34+rnd(40)}V116H0Z`);
  const birds = p.birds(x > 84 ? 24 : 115, 18 + rnd(13));
  switch (cities.get(name)) {
    case 'coast':
      return sky + hills + p.sea(74,x) + p.sail(60+rnd(46),91,.64)
        + path(ink, 'M0 92Q63 119 168 102V116H0Z') + birds
        + p.palm(-3,109,.8+rnd(38)/100) + p.palm(170,118,-.51-rnd(55)/100);
    case 'port':
      return sky + p.skyline(80,mid,24+rnd(18)) + p.sea(79,x) + birds
        + p.sail(8+rnd(24),87,.65) + p.sail(54+rnd(41),94,1.23+rnd(50)/100) + p.sail(122+rnd(22),99,.6);
    case 'highlands': {
      const high = 54+rnd(50);
      return sky + path(mid,`M0 99L31 ${30+rnd(30)}L56 70L129 ${30+rnd(25)}L168 78V116H0Z`)
        + path(ink,`M0 100L${high} 20L168 99V116H0Z`)
        + group(high,20,1,1,path(paper,'M-32 30L0 0L29 29L8 17L15 34L-3 15L-10 24L-12 18Z'))
        + path(light,'M0 85Q49 102 106 86T168 89V116H0Z')
        + p.skyline(116,ink,15) + birds;
    }
    case 'terraces':
      return sky + hills + repeat(5,i => path([light,mid,ink,mid,ink][i],
        `M0 ${65+i*10}Q${20+rnd(30)} ${42+i*13} 86 ${67+i*10}T168 ${59+i*11}V116H0Z`)) + birds
        + p.palm(x < 84 ? 171 : -3,114,x < 84 ? -.9 : .9);
    case 'tiled': {
      const wall = path(ink, 'M0 0H65V24Q65 38 40 51V116H0ZM168 0H103V24Q103 38 128 51V116H168ZM0 0H168V10H0Z');
      return sky + hills + p.skyline(101,mid,22) + path(ink, 'M0 97H168V116H0Z')
        + p.palm(54,99,.52) + wall
        + line(gold,1.8,repeat(4,i=>`M8 ${10+i*25}l10 -9 10 9-10 9ZM140 ${10+i*25}l10 -9 10 9-10 9Z`))
        + path(light,'M74 94H100L126 116H46Z');
    }
    case 'rooftops':
      return sky + p.skyline(97,mid,40) + birds
        + repeat(7,i=>group(i*25-3,102,1,.53 + rnd(65)/100,
          path(ink,'M0 2V-43L13 -60L26 -43V2Z') + path(rnd(2)?light:gold,'M2 0V-42H23V0Z')
          + p.windows(5,-37,3,3,ink,6,10) + circle(paper,13,-46,2)))
        + path(ink,'M0 102H168V116H0Z');
    case 'river':
      return sky + p.skyline(85,mid,24+rnd(26)) + p.sea(85,x) + birds
        + line(ink,4,`M0 77Q82 ${rnd(46)-30} 168 77`)
        + path(ink,'M0 74H168V81H0ZM31 73V90H39V73ZM129 73V90H137V73Z')
        + line(paper,1.7,'M0 75H168') + p.sail(70+rnd(35),100,.5);
    default: return null;
  }
}
