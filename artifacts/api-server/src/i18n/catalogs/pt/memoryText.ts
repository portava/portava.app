import type { memoryText as en } from "../en/memoryText.js";
import type { Translation } from "../../index.js";

export const memoryText: Translation<typeof en> = {
  title: "“{title}”",
  fromDate: "Uma lembrança de {date}",
  inPlace: "Uma lembrança em {place}",
  place: "em {place}",
  photos: { one: "{count} foto", other: "{count} fotos" },
  andPeople: { one: "com {count} pessoa", other: "com {count} pessoas" },
  people: { one: "Com {count} pessoa", other: "Com {count} pessoas" },
  caption: "Você escreveu: “{caption}”",
  nothing: "Esta lembrança ainda não tem detalhes para resumir.",
  aiDisclosure: "Resumos com IA são opcionais. Quando você pede um, o Portava envia algumas informações sobre essa única lembrança a um serviço de IA (OpenAI, pela integração de IA do nosso provedor de hospedagem) para escrever um rascunho curto: seu título e sua legenda exatamente como você os escreveu, a data, a cidade e o país como estão guardados na lembrança (menos, ou nada, se você definiu que a localização mostre menos) e quantas fotos e pessoas marcadas ela tem. Coordenadas do mapa, nomes das pessoas que você marcou, legendas das fotos e qualquer coisa que outra pessoa escreveu nunca são enviados. Lembranças que você definiu para não trazer de volta, manter privadas para sempre ou não usar para personalizar nunca são enviadas. O rascunho é conferido com essas informações, mostrado só para você e não é salvo pelo Portava, a menos que você decida usá-lo. Você pode desativar isto a qualquer momento.",
  control_DO_NOT_RESURFACE: "“Não trazer de volta”",
  control_DO_NOT_INCLUDE_IN_RECAPS: "“Deixar fora das retrospectivas”",
  control_KEEP_PRIVATE_FOREVER: "“Manter privado para sempre”",
  control_RETAIN_BUT_DO_NOT_PERSONALIZE: "“Manter, mas não personalizar com base nisto”",
  notSent: "Esta lembrança está configurada como {names}, por isso não é enviada à IA. Você pode mudar isso nas configurações da lembrança.",
  returningTo: "De volta a {id}",
  travellingWith: "Em viagem com {id}",
};
