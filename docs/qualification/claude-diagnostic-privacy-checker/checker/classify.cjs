'use strict';
/**
 * Leaf categories. A name match only NOMINATES a value for review; the traced
 * origin and a human-written disposition decide what it is.
 */
const CATEGORIES = [
  ['credential', /(^|[^a-z])(token|secret|password|passcode|otp|api_?key|authorization|cookie|bearer|signature|dsn|invite_?code|join_?code|share_?token|push_?token|device_?key)s?$/i],
  ['contact', /(e_?mail|phone(_?number)?|msisdn)s?$/i],
  ['coordinates', /(^|_|\.)(lat|lng|lon|latitude|longitude|coords?|coordinates|center|centroid|geometry|geohash|position|bbox|bounds|last_?known_?location)$|(Lat|Lng|Latitude|Longitude|Coords|LatLng)$/],
  ['free_text', /(^|_)(query|q|search|text|raw_?text|body|message_?body|note|notes|caption|comment|description|bio|prompt|transcript|title|reason_?detail|details|content|answer|reply|snippet|subject)$|(Query|Text|Note|Notes|Caption|Comment|Description|Prompt|Transcript|Title|Content|Answer)$/],
  ['person_name', /(^|_)(handle|username|display_?name|full_?name|first_?name|last_?name)$|(Handle|Username|DisplayName|FullName)$/],
  ['url_or_path', /(^|_)(url|uri|href|path|storage_?path|object_?path|file_?path|file_?name|bucket|referer|referrer)$|(Url|Uri|Path|FileName)$/],
  ['ip_or_agent', /(^|_)(ip|ip_?address|user_?agent|ua|x_?forwarded_?for)$|(Ip|IpAddress|UserAgent)$/],
  ['calendar', /(^|_)(starts?_?at|ends?_?at|departure|arrival|date|dates|check_?in|check_?out|start_?date|end_?date|birth_?date|dob)$|(StartsAt|EndsAt|StartDate|EndDate|Departure|Arrival)$/],
  ['place_text', /(^|_)(city|country|address|neighborhood|place_?name|venue|destination|location|area|region|locality)$|(City|Country|Address|PlaceName|Venue|Destination|Location|Neighborhood)$/],
  ['opaque_object', /(^|_)(payload|row|rows|record|entry|entries|item|items|raw|data|params|input|event|session|profile|user|member|combo|args|opts|options|context|snapshot|result|response|meta|metadata|json|extra)$|(Payload|Row|Rows|Record|Entry|Input|Params|Result|Response|Data|Body)$/],
  ['identifier', /(^|_)(id|ids|uuid|key|hash|slug|ref)$|(Id|Ids|Uuid|Key|Hash|Slug|Ref)$|_id(s)?$/],
];
const AGGREGATE = /(count|total|num|size|length|ms|seconds|minutes|hours|days|duration|elapsed|attempts?|retries|limit|offset|page|index|depth|version|status|statusCode|code|stage|phase|kind|type|mode|level|enabled|ok|success|failed|skipped|inserted|updated|deleted|scanned|processed|remaining|threshold|ratio|rate|score|bytes|port|pid|locale|method|surface|event|op|operation|flag|table|column|source|provider|bucket_?name|model|reason_?code|table_?name|step|scope|job|worker|policy)$/i;

function classifyLeaf(leaf) {
  const origins = leaf.origins;
  const kinds = new Set(origins.map((o) => o.origin));
  const names = [leaf.key, leaf.name].filter(Boolean);
  if ([...kinds].every((k) => k === 'literal')) return 'static';

  // error-shaped values first: their property decides what escapes.
  const errish = origins.some((o) => o.origin === 'thrown' || o.origin === 'constructed-error' || /(^|\.)([a-zA-Z]*[eE]rror|[a-zA-Z]*Err|err|reason|cause)(\.|$)/.test(o.path)) ||
    /^(err|error|e|cause|[a-zA-Z]*Err|[a-zA-Z]*Error)$/.test(leaf.name || '');
  if (errish) {
    const tail = (leaf.name || '').toLowerCase();
    if (/^(code|status|statuscode|name|errno|errcode|errorcode)$/.test(tail)) return 'error_code';
    if (/^(details|detail|hint)$/.test(tail)) return 'error_detail';
    if (/^(message|msg|stack|errmsg|errormessage|errorstack)$/.test(tail) || leaf.stringified) return 'error_message';
    if (['length', 'size'].includes(tail)) return 'aggregate';
    return 'error_object';
  }
  if ([...kinds].every((k) => k === 'literal' || k === 'aggregate')) return 'aggregate';
  for (const [cat, re] of CATEGORIES) {
    if (names.some((n) => re.test(n))) {
      if ((cat === 'opaque_object' || cat === 'identifier') && names.some((n) => AGGREGATE.test(n)) && cat !== 'identifier') continue;
      return cat;
    }
  }
  if (names.some((n) => AGGREGATE.test(n))) return 'aggregate';
  return 'other';
}
const NEEDS_REVIEW = new Set(['credential', 'contact', 'coordinates', 'free_text', 'person_name', 'url_or_path', 'ip_or_agent', 'calendar', 'place_text', 'opaque_object', 'other', 'error_detail']);
module.exports = { classifyLeaf, NEEDS_REVIEW, CATEGORIES };
