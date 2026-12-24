/**
 * One pin of every kind that offers Share on the map, and the pages the server answers for whoever
 * opens the link. For the tests of the map's two Share buttons.
 *
 * Both lists that decide are read from their source: the pages from the server's own table, the kinds from
 * the projectors that build the pins. A kind that starts to offer Share is missing here until a pin of it is added.
 */
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

import { buildCompassMapMode } from '../features/map/compass/compassMapModel.ts';
import { projectCompassResult } from '../features/map/projection/clientProjection.ts';
import type { MapObject } from '../types/mapObjects.ts';
import {
  MEETING_TRIP_ID, SAVED_CATALOGUE_ID, eventObject, gemObject, meetingPointObject, placeObject, savedPlaceObject, tripObject,
} from './mapEntities.ts';

const SERVER = join(__dirname, '../../../artifacts/api-server/src');
const PAGES = join(SERVER, 'routes/wellKnownShare.ts');

/** The app can be checked out without the server; then there is no table to compare with. */
export const serverAvailable = existsSync(PAGES);

/** The first part of every address the server has a page for, as its table names them. */
export function serverPages(): string[] {
  const table = readFileSync(PAGES, 'utf8').split('const ENTITY_SPECS')[1] ?? '';
  return [...table.matchAll(/^ {4}webSegment: "([\w-]+)",$/gm)].map((match) => match[1]);
}

/** The kinds whose projector offers Share. */
export function kindsOfferingShare(): string[] {
  const lib = join(SERVER, 'lib');
  const files = [
    ...['mapProjection.ts', 'mapProjectPlace.ts', 'temporalProjection.ts'].map((file) => join(lib, file)),
    ...readdirSync(join(lib, 'mapProducers')).map((file) => join(lib, 'mapProducers', file)),
    join(__dirname, '../features/map/projection/clientProjection.ts'),
  ];
  const kinds: string[] = [];
  for (const file of files) for (const projector of readFileSync(file, 'utf8').split(/^ +kind: ["']/m).slice(1)) {
    if (/["']share["']/.test(projector)) kinds.push(projector.split(/["']/)[0]);
  }
  return [...new Set(kinds)].sort();
}

export const PIN_ID = '0b5f3a52-8c1d-4c7e-9a64-2f1e7d3c9b10';

/** A Compass answer as the map draws it: these picks offer Share too. */
export function compassPick(type: string, data: Record<string, unknown> = {}): MapObject {
  const answer = projectCompassResult({ id: PIN_ID, type, title: 'Compass says', data: { lat: 16.06, lng: 108.22, ...data } } as never)!;
  return buildCompassMapMode([{
    id: PIN_ID, title: answer.title, lat: 16.06, lng: 108.22, kind: answer.kind, detailRoute: answer.interaction?.detailRoute, raw: answer,
  }]).objects[0] as MapObject;
}

/** [what it is, the pin, the id its public page is found by] */
export const SHAREABLE_PINS: [string, MapObject, string][] = [
  ['a gem', gemObject({ id: PIN_ID }), PIN_ID],
  ['an event', eventObject({ id: PIN_ID }), PIN_ID],
  ['a public trip', tripObject({ id: PIN_ID, visibility: 'public' }), PIN_ID],
  ['a meeting point', meetingPointObject(), MEETING_TRIP_ID],
  ['a place', placeObject(), 'dddddddd-0000-0000-0000-0000000000p1'],
  ['a saved place', savedPlaceObject(), SAVED_CATALOGUE_ID],
  ['a gem Compass picked', compassPick('hidden_gem'), PIN_ID],
  ['an event Compass picked', compassPick('event'), PIN_ID],
];
