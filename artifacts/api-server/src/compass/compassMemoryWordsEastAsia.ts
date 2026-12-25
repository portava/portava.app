/** The words of compassMemoryLanguages.ts in Korean and Chinese, beside the names in our own list of places. */

/** What can stand behind a word that is not part of it: "카페를", "해변 산책", but not "카페인" (caffeine). */
export const KOREAN_WORD_END = "(?=(?:들|투어|여행|산책|거리)?(?:을|를|은|는|이|가|과|와|에|에서|에서의|으로|로|도|만|의|이나|나|이랑|랑|하고|보다|처럼|까지|부터|마다)?(?![\\p{L}\\p{M}\\p{N}]))";

export const KOREAN_AND_CHINESE_ALSO: Record<"ko" | "zh", Record<string, string>> = {
  ko: {
    "커피": "coffee cafe", "커피숍": "coffee cafe", "맛집": "restaurant food", "식당": "restaurant food", "길거리 음식": "street food", "길거리음식": "street food", "해산물": "seafood", "회": "seafood", "채식": "vegetarian", "비건": "vegan",
    "바다": "beach", "바닷가": "beach", "해변": "beach", "해수욕장": "beach", "등산": "hiking", "트레킹": "hiking", "하이킹": "hiking", "자연": "nature", "숲": "nature", "야시장": "night market", "전통시장": "market", "시장": "market",
    "밤 문화": "nightlife", "나이트라이프": "nightlife", "클럽": "nightlife club", "술집": "bar", "펍": "bar pub", "루프탑 바": "rooftop bar", "조용한": "quiet", "조용하고": "quiet", "한적한": "quiet", "전망": "viewpoint sightseeing", "야경": "viewpoint sightseeing", "경치": "viewpoint sightseeing",
    "라이브 음악": "live music", "사진": "photography", "미술관": "museum gallery art", "박물관": "museum", "온천": "spa", "공원": "park garden", "섬": "island", "절": "temple", "사찰": "temple",
  },
  zh: {
    "咖啡": "coffee cafe", "饭店": "restaurant food", "餐馆": "restaurant food", "街头小吃": "street food", "街边小吃": "street food", "小吃": "street food", "海鲜": "seafood", "素食": "vegetarian", "吃素": "vegetarian", "纯素": "vegan",
    "海边": "beach", "沙滩": "beach", "海滩": "beach", "爬山": "hiking", "登山": "hiking", "徒步": "hiking", "大自然": "nature", "森林": "nature", "夜市": "night market", "菜市场": "market", "集市": "market",
    "夜生活": "nightlife", "夜店": "nightlife club", "酒吧": "bar", "天台酒吧": "rooftop bar", "安静": "quiet", "清静": "quiet", "看风景": "viewpoint sightseeing", "观景": "viewpoint sightseeing", "夜景": "viewpoint sightseeing",
    "现场音乐": "live music", "拍照": "photography", "摄影": "photography", "美术馆": "museum gallery art", "画廊": "gallery art", "温泉": "spa", "寺庙": "temple", "花园": "garden park", "海岛": "island",
  },
};
