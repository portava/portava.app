import type { memoryClaim as en } from "../en/memoryClaim.js";
import type { Translation } from "../../index.js";

export const memoryClaim: Translation<typeof en> = {
  placeAndDate: "기록됨: “{title}”, {place}, {date}.",
  placeOnly: "기록됨: “{title}”, {place}. 날짜는 기록되어 있지 않아요.",
  dateOnly: "기록됨: “{title}”, {date}. 장소는 기록되어 있지 않아요.",
  dateHiddenPlace: "기록됨: “{title}”, {date}. 장소는 이 사용자에게 공유되지 않아요.",
  hiddenPlace: "기록됨: “{title}”. 날짜는 기록되어 있지 않아요. 장소는 이 사용자에게 공유되지 않아요.",
  neither: "기록됨: “{title}”. 장소와 날짜가 모두 기록되어 있지 않아요.",
  untitled: "이름 없는 추억",
};
