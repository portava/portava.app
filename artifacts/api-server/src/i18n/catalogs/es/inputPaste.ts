import type { inputPaste as en } from "../en/inputPaste.js";
import type { Translation } from "../../index.js";

export const inputPaste: Translation<typeof en> = {
  coordinates: "Coordenadas pegadas",
  mapLink: "Enlace de mapa",
  line: "Línea pegada",
  eventLink: "Enlace de evento",
  shortMapLink: "Enlace de mapa acortado",
  link: "Enlace",
  flight: "Datos de vuelo",
  hotel: "Reserva de hotel",
  event: "Evento: {title}",
  shortLinkUnread: "Los enlaces de mapa acortados no se pueden leer. Abre el enlace y copia la dirección completa desde el navegador.",
  otherLinkUnread: "Este enlace no es de un mapa que podamos leer (Google Maps, Apple Maps, OpenStreetMap).",
  flightNotPlace: "Los datos de vuelo no se pueden añadir como lugar. Añade la ciudad de destino.",
  bookingWithoutPlace: "No encontramos el nombre ni la dirección del alojamiento en esta reserva.",
  noAnswer: "No pudimos comprobar este elemento: la búsqueda de lugares no respondió.",
  lookupFailed: "No pudimos comprobar este elemento: la búsqueda de lugares falló.",
  pointUnnamed: "No pudimos poner nombre a este punto: la búsqueda de lugares no respondió.",
  unchecked: "No pudimos comprobar este elemento.",
  eventUnchecked: "No pudimos comprobar este enlace de evento.",
};
