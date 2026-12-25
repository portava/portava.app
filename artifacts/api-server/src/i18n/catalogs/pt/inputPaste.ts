import type { inputPaste as en } from "../en/inputPaste.js";
import type { Translation } from "../../index.js";

export const inputPaste: Translation<typeof en> = {
  coordinates: "Coordenadas coladas",
  mapLink: "Link do mapa",
  line: "Linha colada",
  eventLink: "Link do evento",
  shortMapLink: "Link de mapa encurtado",
  link: "Link",
  flight: "Detalhes do voo",
  hotel: "Reserva de hotel",
  event: "Evento: {title}",
  shortLinkUnread: "Links de mapa encurtados não podem ser lidos. Abra o link e copie o endereço completo do navegador.",
  otherLinkUnread: "Este link não é de um mapa que possamos ler (Google Maps, Apple Maps, OpenStreetMap).",
  flightNotPlace: "Os detalhes do voo não podem ser adicionados como lugar. Adicione a cidade de destino.",
  bookingWithoutPlace: "Não encontramos o nome nem o endereço da hospedagem nesta reserva.",
  noAnswer: "Não foi possível verificar este item: a busca de lugares não respondeu.",
  lookupFailed: "Não foi possível verificar este item: a busca de lugares falhou.",
  pointUnnamed: "Não foi possível dar um nome a este ponto: a busca de lugares não respondeu.",
  unchecked: "Não foi possível verificar este item.",
  eventUnchecked: "Não foi possível verificar este link de evento.",
};
