import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { answerLabel, isArea, isTown, nothingFound, picksOfRound, placeToLookUp, readCompassAnswer, type CompassAnswer } from '../compassAnswer.ts';

const answer = (more: Partial<CompassAnswer> = {}): CompassAnswer => ({ kinds: [], neverOnMap: [], city: 'Lisbon', cityNamed: false, unknownPlace: null, onlyUnknownWords: false, mayChooseCity: true, everyWord: true, withoutPlace: 0, heldBack: null, ...more });

describe('what the server says it understood', () => {
  it('is read as it was sent, and a server from before that says nothing', () => {
    const sent = answer({ kinds: ['event'], neverOnMap: ['buddy'], cityNamed: true, unknownPlace: 'Porto', onlyUnknownWords: true, mayChooseCity: false, withoutPlace: 2, heldBack: 'choices' });
    assert.deepEqual(readCompassAnswer(JSON.parse(JSON.stringify(sent))), sent);
    for (const nothing of [undefined, null, 'x', 4]) assert.equal(readCompassAnswer(nothing), null);
  });
  it('a part that is missing or odd claims nothing', () => {
    assert.deepEqual(readCompassAnswer({ kinds: 'event', neverOnMap: [3], city: '', unknownPlace: 7, withoutPlace: '2', heldBack: 'moon' }), answer({ city: null, everyWord: false }));
  });
});

describe('the line above the bar', () => {
  it('tells a match from what is only the closest, and both from nothing', () => {
    assert.equal(answerLabel('ramen', 3, answer()), 'Showing: ramen');
    assert.equal(answerLabel('quiet ramen', 3, answer({ everyWord: false })), 'Closest in Lisbon: quiet ramen');
    assert.equal(answerLabel('quiet ramen', 3, answer({ everyWord: false, city: null })), 'Closest to: quiet ramen');
    assert.equal(answerLabel('ramen', 0, answer()), 'Nothing found: ramen');
    assert.equal(answerLabel('ramen', 3, null), 'Showing: ramen');
  });
});

it('the line says in which city the closest ones are, when the one that was asked for is not known', () => {
  assert.equal(answerLabel('bars in Porto', 3, answer({ everyWord: false, unknownPlace: 'Porto' })), '“Porto” is not known yet. Closest in Lisbon');
  assert.equal(answerLabel('ramen in Mandaue', 3, answer({ unknownPlace: 'Mandaue' })), 'Showing: ramen in Mandaue', 'the rows name it');
});

describe('the card when nothing was found', () => {
  const body = (more: Partial<CompassAnswer>) => nothingFound('x', answer(more));
  it('says what was looked for and where', () => {
    assert.deepEqual(body({}), { title: 'Nothing found in Lisbon', body: 'No place, event or hidden gem there matches “x”. Try other words or another city.' });
    assert.match(body({ kinds: ['event'] }).body, /^No event there matches/);
    assert.match(body({ kinds: ['place', 'hidden_gem'] }).body, /^No place or hidden gem there matches/);
  });
  it('says that Buddies, people and trips are not looked for here', () => {
    assert.equal(body({ neverOnMap: ['buddy'] }).title, 'Compass can’t look for Buddies here');
    assert.equal(body({ neverOnMap: ['people', 'trip'] }).title, 'Compass can’t look for people or trips here');
  });
  it('asks for a city when none is known', () => assert.equal(body({ city: null }).title, 'Which city?'));
  it('does not ask again for a city that was named', () => {
    assert.deepEqual(body({ city: null, unknownPlace: 'Porto' }), { title: 'Compass does not know “Porto” yet', body: 'Try the name of a larger city nearby.' });
    assert.deepEqual(body({ unknownPlace: 'Porto' }), { title: 'Nothing found in Lisbon', body: 'Compass does not know “Porto” yet, so it looked in Lisbon.' });
  });
  it('says which setting keeps it from looking in another city', () => {
    assert.match(body({ city: null, mayChooseCity: false }).body, /turn on “Use chosen city” in the Compass settings/);
    assert.match(body({ unknownPlace: 'Porto', mayChooseCity: false }).body, /while “Use chosen city” is off/);
  });
  it('does not say that nothing exists when it only has no exact place', () => {
    assert.match(body({ withoutPlace: 1 }).body, /^One result in Lisbon/);
    assert.match(body({ withoutPlace: 3 }).body, /^3 results in Lisbon/);
  });
  it('says when the own settings or a Safe Return keep the results back, and not that there are none', () => {
    assert.deepEqual(body({ heldBack: 'choices' }), { title: 'Your choices leave these out', body: 'There are results in Lisbon, but what you chose in Compass Preferences keeps them off the map.' });
    assert.equal(body({ heldBack: 'safe_return' }).title, 'Safe Return is on');
  });
  it('claims nothing about the question when the server did not say', () => {
    assert.deepEqual(nothingFound('x', null), { title: 'Nothing found', body: 'Compass found nothing for “x” to show on the map.' });
  });
});

describe('where the map may go without a result', () => {
  it('only for a name that Compass does not know, and then to that name', () => {
    assert.equal(placeToLookUp('Mandaue', answer({ onlyUnknownWords: true })), 'Mandaue');
    assert.equal(placeToLookUp('events in Porto', answer({ unknownPlace: 'Porto' })), 'Porto');
    assert.equal(placeToLookUp('spa', answer()), null);
    assert.equal(placeToLookUp('Mandaue', answer({ onlyUnknownWords: true, withoutPlace: 1 })), null);
    assert.equal(placeToLookUp('Lux', answer({ onlyUnknownWords: true, heldBack: 'choices' })), null);
  });
  it('to a town or a country, not to a shop or a street', () => {
    for (const area of ['city', 'suburb', 'country']) assert.equal(isArea(area), true);
    for (const other of ['amenity', 'shop', 'road', undefined]) assert.equal(isArea(other), false);
    assert.deepEqual(['city', 'town', 'suburb', 'country', undefined].map(isTown), [true, true, false, false, false]);
  });
});

describe('"Show me something else"', () => {
  const all = Array.from({ length: 12 }, (_, i) => ({ id: `p${i}`, title: `Place ${String.fromCharCode(122 - i)}`, lat: 1, lng: 1, score: 12 - i }));
  const ids = (round: number) => picksOfRound(all, round).map((one) => one.candidate.id);
  it('brings the next of the answer, in the order of the server, and begins again after the last', () => {
    assert.deepEqual([ids(0), ids(1), ids(2), ids(3)], [['p0', 'p1', 'p2', 'p3', 'p4'], ['p5', 'p6', 'p7', 'p8', 'p9'], ['p10', 'p11'], ids(0)]);
  });
  it('of no answer there is nothing', () => assert.deepEqual(picksOfRound([], 1), []));
});
