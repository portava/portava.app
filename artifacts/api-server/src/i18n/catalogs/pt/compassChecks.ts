import type { compassChecks as en } from "../en/compassChecks.js";
import type { Translation } from "../../index.js";

export const compassChecks: Translation<typeof en> = {
  unknownHours: "Não consegui verificar o horário de abertura ou de fechamento.",
  unknownPrice: "Não consegui verificar o preço da entrada.",
  freeAdmission: "{name} consta como tendo entrada gratuita.",
  note: "Nota sobre a precisão:",
  live_claim_without_verified_source: "nenhuma fonte foi verificada ao vivo nesta resposta, por isso considere tudo o que está acima sobre a situação atual como a última informação conhecida, não como algo verificado agora.",
  wait_time_without_source: "nenhuma ferramenta informou um tempo de espera ou de fila nesta resposta, por isso qualquer tempo de espera acima não é uma medição.",
  crowd_claim_without_observation: "nenhuma ferramenta informou quanta gente há nesta resposta, por isso qualquer afirmação acima sobre o movimento atual de um lugar não é uma medição.",
  travel_duration_without_route: "nenhuma ferramenta informou uma rota ou um tempo de trajeto nesta resposta, por isso qualquer duração de trajeto acima é uma estimativa, não uma rota medida.",
  truth_class_not_qualified: "a base de pelo menos um lugar acima não é uma observação (é uma previsão, uma dedução, relatos que discordam, dados antigos ou nenhuma informação atual), por isso qualquer estado afirmado sobre ele acima tem essa ressalva, mesmo onde a frase não a menciona.",
};
