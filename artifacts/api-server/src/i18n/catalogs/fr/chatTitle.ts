import type { chatTitle as en } from "../en/chatTitle.js";
import type { Translation } from "../../index.js";

export const chatTitle: Translation<typeof en> = {
  tripChat: "Discussion du voyage",
  trustedCircle: "Cercle de confiance",
  trustedCircleOf: "Cercle de confiance ({name})",
  circleOf: "Cercle ({name})",
};
