/**
 * The questions of telegraphCommandTexts.ts in Korean and Chinese. The first row that fits wins, so what can stand in any
 * question ("오늘 일정", "今天的安排") comes behind what says more exactly what is asked for.
 */
import type { TelegraphIntent } from "../routes/telegraphCommands.js";

const KO_TODAY = "오늘|내일|하루|이따|오늘 ?밤|저녁|주말";
const ZH_TODAY = "今天|今晚|今日|明天|一天|一日|整天|晚上|周末";

/** The command, a word that asks for it, and one that has to stand beside it. */
export const KOREAN_AND_CHINESE: readonly (readonly [intent: TelegraphIntent, first: string, second?: string])[] = [
  ["find_food", "먹을|먹고|먹자|먹지|먹으|맛집|음식|식당|레스토랑|식사|브런치|점심|야식|배 ?고|(?<!\\p{L})밥|저녁 ?(?:밥|메뉴|먹|뭐)"],
  ["fix_schedule_conflict", "겹치|겹쳐|겹쳤|겹친|충돌|중복"],
  ["fill_free_time", "비는 시간|빈 ?시간|남는 시간|자유 ?시간|여유 ?시간|시간이? ?(?:비어|비는|남아|남는|남았)"],
  ["add_to_plan", "추가|넣어|넣을|넣기", "계획|일정|플랜"],
  ["create_meetup_draft", "모임|만남|만나자|만날까|만나기|번개|약속 ?(?:잡|만들)|불러 ?모"],
  ["find_nightlife", "밤 ?문화|나이트라이프|클럽|술집|술 ?(?:마시|마실|한 ?잔)|(?<!\\p{L})바(?:에|를| 추천| 찾|$)|칵테일|밤에 (?:놀|갈)"],
  ["what_is_missing", "빠진|빠뜨|빠트|놓친|부족한|모자란|더 필요|잊은|잊어버"],
  ["plan_day", "계획|일정|코스|플랜", KO_TODAY],
  ["plan_day", "뭐 ?(?:하|할)|어디(?:로)? ?(?:가|갈)", KO_TODAY],
  ["find_food", "吃(?!亏|惊|力|醋)|美食|餐厅|饭店|饭馆|餐馆|早餐|午餐|晚餐|夜宵|宵夜|小吃|饿"],
  ["fix_schedule_conflict", "冲突|重叠|撞(?:了|期|时间|档)|时间重复"],
  ["fill_free_time", "空闲|空档|空余|闲暇|空出来"],
  ["add_to_plan", "添加|加(?:到|进|入)|放(?:到|进)", "计划|行程|日程"],
  ["create_meetup_draft", "聚会|见面|碰面|聚一聚|约(?:大家|人|朋友|个)"],
  ["find_nightlife", "夜生活|酒吧|夜店|喝酒|喝一杯|蹦迪|晚上.{0,4}玩"],
  ["what_is_missing", "缺(?!点)|漏|忘(?:了|记)|少了什么|还差|还需要什么"],
  ["plan_day", "计划|行程|安排|规划", ZH_TODAY],
  ["plan_day", "干什么|做什么|干嘛|去哪|玩什么|怎么过", ZH_TODAY],
];
