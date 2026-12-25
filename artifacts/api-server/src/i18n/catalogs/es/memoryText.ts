import type { memoryText as en } from "../en/memoryText.js";
import type { Translation } from "../../index.js";

export const memoryText: Translation<typeof en> = {
  title: "“{title}”",
  fromDate: "Un recuerdo: {date}",
  inPlace: "Un recuerdo en {place}",
  place: "en {place}",
  photos: { one: "{count} foto", other: "{count} fotos" },
  andPeople: { one: "con {count} persona", other: "con {count} personas" },
  people: { one: "Con {count} persona", other: "Con {count} personas" },
  caption: "Escribiste: “{caption}”",
  nothing: "Este recuerdo todavía no tiene detalles que resumir.",
  aiDisclosure: "Resúmenes con IA opcionales. Cuando pides uno, Portava envía algunos datos de ese recuerdo a un servicio de IA (OpenAI, a través de la integración de IA de nuestro proveedor de alojamiento) para redactar un resumen breve: el título y el texto tal como los escribiste, la fecha, la ciudad y el país tal como están guardados en el recuerdo (menos, o nada, si configuraste su ubicación para mostrar menos), y cuántas fotos y personas etiquetadas tiene. Nunca se envían las coordenadas del mapa, los nombres de las personas que etiquetaste, los textos de las fotos ni nada que haya escrito otra persona. Nunca se envían los recuerdos que configuraste para no volver a mostrarse, para mantenerse en privado para siempre o para no usarse en la personalización. El borrador se compara con esos datos, se te muestra solo a ti y Portava no lo guarda, salvo que decidas usarlo. Puedes desactivar esto en cualquier momento.",
  control_DO_NOT_RESURFACE: "“No volver a mostrar”",
  control_DO_NOT_INCLUDE_IN_RECAPS: "“No incluir en resúmenes”",
  control_KEEP_PRIVATE_FOREVER: "“Mantener privado para siempre”",
  control_RETAIN_BUT_DO_NOT_PERSONALIZE: "“No usar para personalizar”",
  notSent: "Este recuerdo está configurado como {names}, así que no se envía a la IA. Puedes cambiarlo en los ajustes del recuerdo.",
  returningTo: "Volver a {id}",
  travellingWith: "De viaje con {id}",
};
