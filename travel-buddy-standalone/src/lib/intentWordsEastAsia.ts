/**
 * The Korean and Chinese words for intentWords.ts. Chinese has no spaces, and Korean puts its endings and often the next
 * noun onto a word ("다낭에서", "해산물맛집"), so these are found anywhere in a search. A short word that is also a piece
 * of another one stands with what tells them apart: 바 (bar) is in 바다 (sea), 岛 (island) in 青岛, a city. Japanese has some of the signs too, in names (吉祥寺, 明日香) and in other words (独自の, of its own). No look-behind: older browsers do not read the whole file then.
 */
type Field = 'timeSignal' | 'category' | 'social';

export const EAST_ASIAN_WORDS: readonly [Field, string, RegExp][] = [
  ['timeSignal', 'tonight', /오늘 ?(?:밤|저녁)|今晚|今夜|今天晚上/],
  ['timeSignal', 'tomorrow', /내일|明天|明早|明晚|明日(?!香)/],
  ['timeSignal', 'this_weekend', /주말|周末|週末/],
  // The order counts, as in English: a bar is not food.
  ['category', 'nightlife', /밤 ?문화|나이트 ?(?:라이프|클럽)|클럽|술집|펍|포차|라운지|루프탑|칵테일|파티(?!시에)| 바 |夜生活|夜店|夜总会|酒吧|清吧|酒馆|蹦迪|派对|俱乐部/],
  ['category', 'food', /맛집|맛있|음식|먹|식당|레스토랑|카페|커피|밥|요리|디저트|브런치|해산물|배고|점심|저녁 ?식사|아침 ?식사|吃|美食|餐厅|餐廳|餐馆|饭馆|咖啡|早餐|午餐|晚餐|早饭|午饭|晚饭|海鲜|火锅|甜品|奶茶|菜(?!の花)|饿/],
  ['category', 'beach', /해변|해수욕|바다|바닷가|비치|수영|스노클|스노쿨|섬 ?투어|섬 여행|海滩|海灘|沙滩|沙灘|海边|海滨|海岸|海岛|岛屿|小岛|跳岛|浮潜|游泳|看海/],
  ['category', 'adventure', /등산|하이킹|트레킹|서핑|다이빙|카약|래프팅|클라이밍|암벽|패러글라이딩|자전거|모험|액티비티|야외|아웃도어|자연(?!스)|徒步|登山|爬山|攀岩|冲浪|潜水|漂流|皮划艇|滑翔伞|骑行|骑车|露营|户外|探险|冒险|大自然|自然风光/],
  ['category', 'culture', /박물관|미술관|갤러리|전시|[^회]사원|사찰|성당|교회|유적|유산|문화|예술|역사|고궁|랜드마크|博物馆|博物館|美术馆|美術館|画廊|展览|寺(?![田町島尾岡沢本])|庙|教堂|古迹|遗产|遗址|地标|文化|艺术|历史|歷史/],
  ['social', 'solo', /혼자|나 ?홀로|혼행|혼밥|혼술|솔로|一个人|独自(?![のに性])|独行|单人|自己去/],
  ['social', 'crew', /크루(?!즈)|小队|队友|团队/],
  ['social', 'group', /친구|단체|그룹|일행|여럿이|朋友|团体|小组|一群人|结伴/],
];
export const EAST_ASIAN_SAFE = /안전|인증(?! ?샷)|검증|믿을 ?만|신뢰|安全|可靠|靠谱|可信|认证|已验证|放心/;

/** The cities of KNOWN_CITIES in compassIntent.ts. 세부 is Cebu, and "세부 일정" a plan in detail. */
export const EAST_ASIAN_CITIES: Readonly<Record<string, RegExp>> = {
  Cebu: /세부(?! ?(?:일정|정보|사항|내용|계획|적))|宿务|宿雾/, Manila: /마닐라|马尼拉/, Davao: /다바오|达沃/, Makati: /마카티|马卡蒂/, Palawan: /팔라완|巴拉望/, Boracay: /보라카이|长滩岛/, Bali: /발리(?!볼)|巴厘/,
  Bangkok: /방콕|曼谷/, 'Chiang Mai': /치앙 ?마이|清迈/, Phuket: /푸켓|푸껫|普吉/, 'Hong Kong': /홍콩|香港/, Singapore: /싱가포르|싱가폴|新加坡/,
  Tokyo: /도쿄|东京|東京/, Osaka: /오사카|大阪/, Kyoto: /교토|京都/, Seoul: /서울|首尔|首爾/, Busan: /부산|釜山/, Taipei: /타이베이|타이페이|台北|臺北/,
  Paris: /파리(?!바게)|巴黎/, London: /런던|伦敦/, Berlin: /베를린|柏林/, Amsterdam: /암스테르담|阿姆斯特丹/, Rome: /로마(?!네스크)|罗马(?!尼亚)/, Barcelona: /바르셀로나|巴塞罗那/, Lisbon: /리스본|里斯本/,
  Madrid: /마드리드|马德里/, Vienna: /비엔나|维也纳/, Prague: /프라하|布拉格/, Budapest: /부다페스트|布达佩斯/, Athens: /아테네|雅典/, Dubai: /두바이|迪拜/, Istanbul: /이스탄불|伊斯坦布尔/, Cairo: /카이로|开罗/,
  Nairobi: /나이로비|内罗毕/, 'Cape Town': /케이프 ?타운|开普敦/, Marrakech: /마라케시|马拉喀什/, 'New York': /뉴욕|纽约/, 'Los Angeles': /로스앤젤레스|洛杉矶/, Miami: /마이애미|迈阿密/,
  Chicago: /시카고|芝加哥/, Toronto: /토론토|多伦多/, Vancouver: /밴쿠버|温哥华/, Sydney: /시드니|悉尼/, Melbourne: /멜버른|墨尔本/, Auckland: /오클랜드|奥克兰/,
};
