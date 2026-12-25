import type { chatTitle as en } from "../en/chatTitle.js";
import type { Translation } from "../../index.js";

export const chatTitle: Translation<typeof en> = {
  tripChat: "Chat del viaje",
  trustedCircle: "Círculo de confianza",
  trustedCircleOf: "Círculo de confianza de {name}",
  circleOf: "Círculo de {name}",
};
