import type { memoryText as en } from "../en/memoryText.js";
import type { Translation } from "../../index.js";

export const memoryText: Translation<typeof en> = {
  title: "「{title}」",
  fromDate: "{date}の思い出",
  inPlace: "{place}の思い出",
  place: "{place}で",
  photos: { other: "写真{count}枚" },
  andPeople: { other: "{count}人と一緒" },
  people: { other: "{count}人と一緒" },
  caption: "書いた言葉：「{caption}」",
  nothing: "この思い出には、まだ要約できる情報がありません。",
  aiDisclosure: "AIによる要約（任意）。要約を依頼すると、Portavaはその思い出1件に関するいくつかの情報をAIサービス（OpenAI。ホスティング事業者のAI連携を通じて利用）に送信し、短い要約の下書きを作成します。送信されるのは、書かれたままのタイトルとキャプション、日付、思い出に保存されている都市と国・地域（位置の表示を控えめに設定している場合は、それより少ないか、送信されません）、写真の枚数とタグ付けされた人数です。地図の座標、タグ付けした人の名前、写真のキャプション、ほかの人が書いた内容は送信されません。「再表示しない」「ずっと非公開にする」「パーソナライズに使用しない」に設定した思い出が送信されることもありません。下書きは上記の情報と照合され、本人にのみ表示されます。使うことを選ばない限り、Portavaには保存されません。この機能はいつでもオフにできます。",
  control_DO_NOT_RESURFACE: "「この思い出を今後は自動で表示しない」",
  control_DO_NOT_INCLUDE_IN_RECAPS: "「ふりかえりに含めない」",
  control_KEEP_PRIVATE_FOREVER: "「ずっと非公開にする」",
  control_RETAIN_BUT_DO_NOT_PERSONALIZE: "「パーソナライズに使用しない」",
  notSent: "この思い出は{names}に設定されているため、AIには送信されません。思い出の設定で変更できます。",
  returningTo: "{id}を再び訪問",
  travellingWith: "{id}と一緒に旅行",
};
