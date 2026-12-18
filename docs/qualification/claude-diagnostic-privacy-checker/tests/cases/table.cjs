'use strict';
/**
 * One row per defect and field. `leaks(result)` says whether the canary reached
 * the sink; `keep` lists what an engineer still needs there after a repair.
 */
const S = require('./server.cjs');
const M = require('./mobile.cjs');
const C = require('../lib/canaries.cjs');

const text = (r, sink) => (sink ? r.sinks[sink] : Object.values(r.sinks).flat()).join('\n');
const has = (sink, ...needles) => (r) => needles.some((n) => text(r, sink).includes(n));
const row = (finding, name, run, leaks, keep = [], sink) => ({ finding, name, run, leaks, keep, text: (r) => text(r, sink) });
const NUM = String(C.lat);

const defects = [
  row('DP-01', 'AI reply that quotes the chat', (r) => S.telegraph(r, 'reply'), has('server_log', C.chat), [/AI response not valid JSON/, /"finishReason":"length"/, /"replyLength":\d+/]),
  row('DP-01', 'AI reply that names the recipient', (r) => S.telegraph(r, 'recipient'), has('server_log', C.person), [/AI response not valid JSON/]),
  row('DP-02', 'push token field', (r) => S.push(r, 'token'), has('server_log', C.tokenCore), [/"errCode":"DeviceNotRegistered"/, /recipient device is not registered/, /"ticketIndex":0/]),
  row('DP-02', 'push token inside the provider message', (r) => S.push(r, 'message'), has('server_log', C.tokenCore), [/is not a registered push notification recipient/]),
  row('DP-02', 'push token cut off before its bracket', (r) => S.push(r, 'truncated'), has('server_log', C.tokenCore), [/DeviceNotRegistered/]),
  row('DP-02', 'push ticket with no message or code', (r) => S.push(r, 'undetailed'), has('server_log', C.tokenCore), [/"errCode":"unknown"/]),
  ...[['nominatim_rejected', /nominatim search failed/], ['search_failed', /place search failed/], ['autocomplete_failed', /Google Places/]].map(([sink, keep]) =>
    row('DP-03', `typed place search: ${sink}`, (r) => S.placeSearch(r, 'query'), has(sink, C.search), [keep, /"(q|input)Length":29/, /"err":/], sink)),
  row('DP-03', 'client address on the autocomplete limit', (r) => S.placeSearch(r, 'ip'), has('autocomplete_limited', C.ip), [/rate limit hit/, /"retryAfterMs":900/], 'autocomplete_limited'),
  row('DP-03', 'typed place search: Foursquare', (r) => S.foursquare(r, 'query'), has('server_log', C.search), [/Foursquare search failed/, /"qLength":29/]),
  ...[['search', /discovery\/search failed/], ['suggest', /type unreadable/], ['suggest_failed', /discovery\/suggest failed/]].map(([stage, keep]) =>
    row('DP-03', `typed discovery search: ${stage}`, (r) => S.discoverySearch(r, 'query', stage), has('server_log', C.search), [keep, /"qLength":29/])),
  row('DP-04', 'typed map search', (r) => M.mapGeocode(r, 'query'), has('device_log', C.search), [/geocode succeeded/]),
  row('DP-04', 'map search on an HTTP failure', (r) => M.mapGeocode(r, 'http'), has('device_log', C.search), [/HTTP 503/]),
  row('DP-04', 'map search with no result', (r) => M.mapGeocode(r, 'empty'), has('device_log', C.search), [/no results/]),
  row('DP-04', 'resolved coordinates', (r) => M.mapGeocode(r, 'coordinates'), has('device_log', NUM), [/calling easeTo/]),
  row('DP-04', 'resolved address', (r) => M.mapGeocode(r, 'address'), has('device_log', C.address), [/geocode succeeded/]),
  row('DP-04', 'error thrown by the request', (r) => M.mapGeocode(r, 'thrown'), has('device_log', C.search), [/geocode error TypeError/]),
  ...[['message', C.note], ['nested', C.note], ['array', C.note], ['query', C.search], ['long', C.note], ['thrown', C.note], ['thrownText', C.note], ['errorName', C.note]].flatMap(([plant, canary]) =>
    ['device_log', 'breadcrumb'].map((sink) => row('DP-05', `service failure, ${plant} value, ${sink}`, (r) => M.serviceHelpers(r, plant), has(sink, canary), [/tripCrewLocation\.(request|threw)/], sink))),
  row('DP-05', 'service failure while the breadcrumb store itself fails', (r) => M.serviceHelpers(r, 'sentryFails'), has('device_log', C.note), [/409/]),
  row('DP-05', 'crew share: ids the server quotes back', (r) => M.serviceCallers(r, 'crewShare'), has(null, M.B_ID), [/tripCrewLocation\.request/, /400/]),
  ...['crewThrow', 'blocksThrow', 'reportsThrow'].map((p) => row('DP-05', `real caller: ${p}`, (r) => M.serviceCallers(r, p), has(null, C.note), [/\.threw/, /Error/])),
  row('DP-06', 'rejected profile row, plain error object', (r) => S.profileEnsure(r, 'details'), has('server_log', C.row, C.email), [/"code":"23514"/, /profiles_name_check/, /profile\/ensure upsert failed/]),
  row('DP-06', 'rejected profile key, error instance', (r) => S.profileEnsure(r, 'class'), has('server_log', C.row), [/"code":"23505"/, /"type":"Error"/]),
  ...['err', 'error'].map((k) => row('DP-06', `database details under ${k}`, (r) => S.errorKeys(r, k), has('server_log', C.note), [/"code":"23514"/, /shorten it/, /trip_notes_len/])),
  ...['switch', 'switchThenRecord', 'switchOnUnmount'].map((p) => row('DP-07', `media events across an account change: ${p}`, (r) => M.mediaBatch(r, p), (r) => r.sent.some((x) => x.as === 'B' && x.media.includes(C.media)))),
  row('DP-10', 'destination number in the mock SMS log', (r) => S.mockSms(r, 'to'), has('server_log', C.phone), [/mock SMS queued/]),
  row('DP-11', 'venue of a location-verified post', (r) => S.geotag(r, 'venue'), has('server_log', C.venue), [/"postId":"post-1"/, /credit withheld/]),
];

/** Same code, nothing sensitive planted or a path that already keeps it out. Must be clean before AND after. */
const clean = [
  ...['valid', 'request', 'empty'].map((p) => row('DP-01', `AI reply control: ${p}`, (r) => S.telegraph(r, p), has(null, 'CANARY'))),
  ...['none', 'body', 'network', 'http500'].map((p) => row('DP-02', `push control: ${p}`, (r) => S.push(r, p), has(null, 'CANARY'))),
  row('DP-03', 'place search control', (r) => S.placeSearch(r, 'none'), has(null, 'CANARY')),
  row('DP-03', 'Foursquare control', (r) => S.foursquare(r, 'none'), has(null, 'CANARY')),
  ...['plain', 'noCamera'].map((p) => row('DP-04', `map control: ${p}`, (r) => M.mapGeocode(r, p), has(null, 'CANARY'))),
  ...['none', 'nullish', 'code', 'circular', 'network'].map((p) => row('DP-05', `service failure control: ${p}`, (r) => M.serviceHelpers(r, p), has(null, 'CANARY'), p === 'network' ? [/TypeError: Network request failed/] : p === 'code' ? [/"raw":"forbidden"/, /409/, /Conflict/] : [/409/, /Conflict/])),
  row('DP-05', 'service success control', (r) => M.serviceCallers(r, 'clean'), has(null, 'CANARY')),
  row('DP-06', 'database error without details', (r) => S.profileEnsure(r, 'none'), has(null, 'CANARY'), [/"code":"23514"/]),
  row('DP-06', 'database error as a nested cause', (r) => S.errorKeys(r, 'cause'), has(null, 'CANARY')),
  row('DP-10', 'mock SMS control: message body', (r) => S.mockSms(r, 'body'), has(null, 'CANARY')),
  row('DP-11', 'venue control', (r) => S.geotag(r, 'none'), has(null, 'CANARY')),
];

/** The media queue must keep sending a person's own events. */
const delivered = { plain: 1, renewed: 1, sameUserBlocks: 1, duplicate: 1, full: 10, signedOut: 0 };

module.exports = { defects, clean, delivered };
