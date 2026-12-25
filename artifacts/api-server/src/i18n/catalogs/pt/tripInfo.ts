import type { tripInfo as en } from "../en/tripInfo.js";
import type { Translation } from "../../index.js";

export const tripInfo: Translation<typeof en> = {
  straightLine: "Os tempos de trajeto são valores mínimos em linha reta, não rotas medidas. Uma programação mostrada como viável ainda pode não ser.",
  allRouted: "Os tempos de trajeto são estimativas de rota para o horário de partida. Uma programação mostrada como viável ainda pode ter imprevistos.",
  someRouted: "Alguns tempos de trajeto são estimativas de rota; os outros são valores mínimos em linha reta, não rotas medidas. Uma programação mostrada como viável ainda pode não ser.",
  emergencyNumbers: "Confirme os números de emergência locais ao chegar: eles variam por região e podem mudar.",
  entryRules: "As regras de entrada e de visto mudam sem aviso. O Portava mostra dados selecionados com a data da última verificação. Sempre confirme na fonte oficial do governo antes de viajar.",
  addLanding: "Adicione reservas de voo com horário de pouso para preencher o quadro de chegadas.",
  reviewDraft: "Confira e confirme para criar esta viagem.",
  privatePlan: "Plano privado",
  planNotLoaded: "Plano não carregado",
  beforeTrip: "Antes da viagem",
  afterTrip: "Depois da viagem",
  tripDay: "Dia {number}",
  madeItTo: "{plan}: você foi?",
  madeItToThatPlan: "Esse plano: você foi?",
  fromSuggestion: "De uma sugestão: {why}",
  fromIdeas: "Adicionado a partir das ideias para seu tempo livre.",
};
