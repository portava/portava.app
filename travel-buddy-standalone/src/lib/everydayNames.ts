/**
 * How people write the cities, languages and countries of typedNames.ts in Spanish, Portuguese, French, Japanese and Thai,
 * beside the name that the app shows for them: "Holanda" for the Netherlands, "Inglaterra" for the United Kingdom, アメリカ,
 * อเมริกา. Capitals, accents, spaces, full stops and an article in front ("la Hollande") do not count, nor does which of the two
 * Japanese alphabets a word is written in, so each name stands here once.
 */
type Names = Readonly<Record<string, readonly string[]>>;

export const EVERYDAY_CITIES: Names = {
  'Da Nang': ['ダナン', 'ดานัง'], // i18n-ignore: compared with what was typed
  Hanoi: ['Hanói', 'ハノイ', 'ฮานอย'], // i18n-ignore: compared with what was typed
  'Hoi An': ['ホイアン', 'ฮอยอัน'], // i18n-ignore: compared with what was typed
  'Ho Chi Minh City': ['Ciudad Ho Chi Minh', 'Ciudad de Ho Chi Minh', 'Cidade Ho Chi Minh', 'Cidade de Ho Chi Minh', 'Hô Chi Minh-Ville', 'ホーチミン', 'サイゴン', 'โฮจิมินห์', 'โฮจิมินห์ซิตี้', 'โฮจิมิน', 'ไซ่ง่อน', 'ไซง่อน'], // i18n-ignore: compared with what was typed
};

export const EVERYDAY_LANGUAGES: Names = {
  English: ['イングリッシュ', 'อิงลิช'], // i18n-ignore: compared with what was typed
  Mandarin: ['chino', 'mandarín', 'chino mandarín', 'chinês', 'mandarim', 'chinês mandarim', 'chinois', 'chinois mandarin', '北京語', '普通話', 'ちゅうごくご', 'マンダリン', 'จีน', 'จีนกลาง', 'จีนแมนดาริน', 'แมนดาริน'], // i18n-ignore: compared with what was typed
  Spanish: ['castelhano', 'castillan', 'espagnol castillan'], Portuguese: ['português brasileiro', 'portugués brasileño', 'portugais brésilien', 'brasileiro', 'ブラジルポルトガル語'], // i18n-ignore: compared with what was typed
  Japanese: ['にほんご'], Korean: ['coreano', 'coréen', '朝鮮語', '韓国朝鮮語', 'ハングル', 'かんこくご'], // i18n-ignore: compared with what was typed
  Dutch: ['holandés', 'neerlandés', 'holandês', 'neerlandês', 'hollandais', 'néerlandais', 'ฮอลแลนด์', 'ฮอลันดา', 'เนเธอร์แลนด์'], // i18n-ignore: compared with what was typed
  Tagalog: ['filipino', 'philippin', 'タガログ語', 'フィリピン語', 'ピリピノ語', 'ตากาล็อก', 'ตากาล็อค', 'ฟิลิปปินส์', 'ฟิลิปิโน'], // i18n-ignore: compared with what was typed
  Malay: ['malayo', 'malasio', 'malaio', 'malaisien', 'malais', 'マレーシア語', 'มลายู', 'มาเลย์', 'มาเลเซีย'], Indonesian: ['インドネシア語', 'อินโดนีเซีย', 'อินโด'], // i18n-ignore: compared with what was typed
  Swahili: ['suajili', 'suahili', 'suaíli', 'souahéli', 'スワヒリ語', 'สวาฮีลี'], Czech: ['checo', 'tcheco', 'tchèque', 'เช็ก', 'เช็ค'], Romanian: ['rumano', 'romeno', 'roumain'], // i18n-ignore: compared with what was typed
  German: ['独語', 'เยอรมัน', 'เยอรมนี'], French: ['仏語'], Hindi: ['hindú', 'ヒンドゥー語', 'ヒンディー語', 'ヒンズー語'], Vietnamese: ['vietnamita', 'vietnamien', 'ベトナム語', 'เวียตนาม'], Thai: ['tailandés', 'tailandês', 'thaïlandais', '泰語', 'タイ語'], // i18n-ignore: compared with what was typed
};

export const EVERYDAY_COUNTRIES: Names = {
  'United States': ['EE. UU.', 'EUA', 'Estados Unidos de América', 'Estados Unidos da América', "États-Unis d'Amérique", '米国', 'アメリカ', 'アメリカ合衆国', 'สหรัฐ', 'สหรัฐฯ', 'อเมริกา', 'ยูเอสเอ'], // i18n-ignore: compared with what was typed
  'United Kingdom': ['Inglaterra', 'Gran Bretaña', 'Grã-Bretanha', 'Escocia', 'Escócia', 'Gales', 'País de Gales', 'Irlanda del Norte', 'Irlanda do Norte', 'Angleterre', 'Grande-Bretagne', 'Écosse', 'Pays de Galles', 'Irlande du Nord', '英国', 'イングランド', 'スコットランド', 'ウェールズ', '北アイルランド', 'อังกฤษ', 'สกอตแลนด์', 'เวลส์', 'ไอร์แลนด์เหนือ', 'ยูเค'], // i18n-ignore: compared with what was typed
  Netherlands: ['Holanda', 'Países Bajos', 'Países Baixos', 'Hollande', 'Pays-Bas', 'オランダ王国', 'ฮอลแลนด์', 'ฮอลันดา'], // i18n-ignore: compared with what was typed
  'South Korea': ['Corea', 'República de Corea', 'Coreia', 'República da Coreia', 'Corée', 'République de Corée', '大韓民国', 'コリア', 'เกาหลี'], // i18n-ignore: compared with what was typed
  'Czech Republic': ['Chequia', 'República Checa', 'Tchéquia', 'República Tcheca', 'Tchéquie', 'République tchèque', 'チェコ共和国', 'เช็ก', 'เช็ค', 'สาธารณรัฐเช็ก', 'สาธารณรัฐเช็ค', 'เช็กเกีย'], // i18n-ignore: compared with what was typed
  'United Arab Emirates': ['Emiratos', 'Emiratos Árabes', 'EAU', 'Emirados', 'Emirados Árabes', 'Émirats', 'Émirats arabes', 'アラブ首長国', 'ยูเออี', 'เอมิเรตส์', 'อาหรับเอมิเรตส์'], // i18n-ignore: compared with what was typed
  Myanmar: ['Birmania', 'Birmânia', 'Mianmar', 'Birmanie', 'ビルマ', 'พม่า', 'เมียนมา', 'เมียนมาร์'], Belarus: ['Bielorrusia', 'Bielorrússia', 'Biélorussie', '白ロシア', 'เบลารุส'], // i18n-ignore: compared with what was typed
  Eswatini: ['Suazilandia', 'Suazilândia', 'Swaziland', 'スワジランド', 'สวาซิแลนด์'], 'Cape Verde': ['Cabo Verde', 'Cap-Vert', 'カボベルデ', 'ケープベルデ', 'กาบูเวร์ดี', 'เคปเวิร์ด'], // i18n-ignore: compared with what was typed
  'Timor-Leste': ['Timor Oriental', 'Timor Leste', '東チモール', 'ติมอร์ตะวันออก'], 'Vatican City': ['Vaticano', 'Ciudad del Vaticano', 'Cidade do Vaticano', 'Vatican', 'Cité du Vatican', 'Santa Sede', 'Santa Sé', 'Saint-Siège', 'バチカン', 'วาติกัน'], // i18n-ignore: compared with what was typed
  "Côte d'Ivoire": ['Costa de Marfil', 'Costa do Marfim', '象牙海岸', 'ไอวอรีโคสต์', 'ไอวอรี่โคสต์'], 'DR Congo': ['República Democrática del Congo', 'República Democrática do Congo', 'République démocratique du Congo', 'RD Congo', 'RDC', 'コンゴ民主共和国'], // i18n-ignore: compared with what was typed
  Kyrgyzstan: ['Kirguistán', 'Kirguizistán', 'Kirguisia', 'Quirguistão', 'Quirguízia', 'Kirghizistan', 'Kirghizstan', 'キルギスタン', 'คีร์กีซสถาน'], Moldova: ['Moldavia', 'Moldávia', 'Moldavie', 'モルドバ', 'モルダビア'], // i18n-ignore: compared with what was typed
  Vietnam: ['Vietnã', 'Vietname', 'ベトナム', 'ヴィエトナム', 'เวียตนาม'], Singapore: ['Singapura', 'Cingapura', 'สิงค์โปร์', 'สิงคโปร์'], Iran: ['Irã', 'Irão'], Bahrain: ['Baréin', 'Bahrein', 'Barém', 'Bareine', 'Bahreïn'], // i18n-ignore: compared with what was typed
  Zimbabwe: ['Zimbabue', 'Zimbábue', 'Zimbabué'], Botswana: ['Botsuana'], Qatar: ['Catar'], Yemen: ['Iêmen', 'Iémen'], Madagascar: ['Madagáscar'], Malawi: ['Malaui', 'Maláui', 'Malávi'], Vanuatu: ['Vanuátu'], // i18n-ignore: compared with what was typed
  'Saudi Arabia': ['Arabia Saudí', 'Arabia Saudita', 'Arábia Saudita', 'Arabie saoudite', 'サウジ', 'ซาอุ', 'ซาอุดิอาระเบีย'], 'Dominican Republic': ['Rep. Dominicana', 'ドミニカ共和国'], Turkey: ['Turquía', 'Turquia', 'Turquie', 'テュルキエ', 'トルコ共和国', 'ตุรเคีย', 'ทูร์เคีย'], // i18n-ignore: compared with what was typed
  'South Africa': ['Sudáfrica', 'África do Sul', 'Afrique du Sud', '南アフリカ', '南ア', 'อัฟริกาใต้'], Australia: ['豪州', 'ออสเตรเลีย'], 'New Zealand': ['Nueva Zelandia', 'NZ', 'นิวซีแลนด์', 'นิวซีแลน'], China: ['República Popular China', 'República Popular da China', '中華人民共和国'], // i18n-ignore: compared with what was typed
  Japan: ['Japón', 'にっぽん', 'にほん', 'ジャパン', '日本国', 'ญี่ปุ่น'], Thailand: ['タイ王国', 'タイランド', 'ราชอาณาจักรไทย'], Germany: ['República Federal de Alemania', 'ドイツ連邦共和国', 'เยอรมัน', 'เยอรมันนี', 'เยอรมนี'], Switzerland: ['Confédération suisse', 'スイス連邦', 'สวิส', 'สวิสเซอร์แลนด์', 'สวิตเซอร์แลนด์'], // i18n-ignore: compared with what was typed
  Russia: ['Federación Rusa', 'Federación de Rusia', 'Federação Russa', 'Fédération de Russie', 'ロシア連邦'], Taiwan: ['台湾', '中華民国'], Macau: ['Macao', 'มาเก๊า', '澳門'], Mongolia: ['モンゴル国', '蒙古'], Georgia: ['グルジア'], // i18n-ignore: compared with what was typed
  Laos: ['ラオス人民民主共和国', 'สปป.ลาว', 'ลาว'], Cambodia: ['Camboya', 'Camboja', 'Cambodge', 'カンボジア王国', 'เขมร'], Philippines: ['Filipinas', 'フィリピン', 'ฟิลิปปิน'], Italy: ['イタリー', 'อิตาลี่'], India: ['インド共和国'], Ireland: ['República de Irlanda', 'アイルランド共和国'], // i18n-ignore: compared with what was typed
  'North Macedonia': ['Macedonia', 'Macedônia', 'Macédoine', 'マケドニア', 'มาซิโดเนีย'], Greenland: ['Groenlandia', 'Groenlândia', 'Groenland'], Sweden: ['สวีเดน'], Brazil: ['บราซิล'], // i18n-ignore: compared with what was typed
};
