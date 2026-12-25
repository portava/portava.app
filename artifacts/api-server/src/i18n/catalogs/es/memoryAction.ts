import type { memoryAction as en } from "../en/memoryAction.js";
import type { Translation } from "../../index.js";

export const memoryAction: Translation<typeof en> = {
  saved: "Guardado",
  recordedOn: "Este recuerdo registra una visita a {place} el {date}.",
  recorded: "Este recuerdo registra una visita a {place}.",
  pastOnly: "del recuerdo: un registro del pasado, no de ahora",
  openNow: "{place} está abierto ahora mismo.",
  closedNow: "{place} está cerrado ahora mismo.",
  checkedVia: "comprobado el {at} en {source}",
  noCoordinates: "Este lugar no tiene coordenadas guardadas, así que no se puede confirmar que ningún registro en vivo corresponda a él ni decir nada sobre si está abierto ahora.",
  noLiveRecord: "No se confirmó que ningún registro en vivo corresponda a este lugar, o ninguna fuente en vivo respondió, así que no se puede decir nada sobre si está abierto ahora.",
  noHours: "{place}: una fuente en vivo respondió, pero no publicó el horario.",
  bothClaims: "Son dos afirmaciones distintas: una histórica y otra, una lectura reciente de la situación. Ninguna sirve como prueba de la otra.",
  historicalOnly: "Solo histórico. Indica dónde estuviste, no cómo está el lugar ahora: no había ninguna lectura reciente, así que no se puede afirmar nada sobre el presente.",
  tripsUnread: "No se pudieron leer tus viajes, así que no se comprobó el tiempo libre.",
  noTripChosen: "No se eligió ningún viaje, así que no se comprobó el tiempo libre.",
  freeTimeUnread: "No se pudo comprobar el tiempo libre de este viaje.",
  whereItHappened: "Donde ocurrió este recuerdo",
};
