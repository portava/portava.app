/** "a la 1:05", but "a las 14:05": the article of a time in Spanish and Portuguese. */
import assert from 'node:assert/strict';
import { it } from 'node:test';
import { articleOfTime } from '../articleOfTime.ts';
import { tr } from '../core.ts';
import { speaking } from '../testing/speaking.ts';

const said = (locale: string, template: string, time: string) => articleOfTime(locale, template, { time }).replace('{time}', time);

it('is the singular for the hour after one, and the plural for all others', () => {
  for (const [time, spanish, portuguese] of [['1:05', 'a la 1:05', 'à 1:05'], ['01:59', 'a la 01:59', 'à 01:59'], ['11:05', 'a las 11:05', 'às 11:05'], ['13:05', 'a las 13:05', 'às 13:05'], ['10:01', 'a las 10:01', 'às 10:01']] as const) {
    assert.equal(said('es', 'a las {time}', time), spanish);
    assert.equal(said('pt', 'às {time}', time), portuguese);
  }
  assert.equal(said('es', 'Las {time}. De las {time} (las {time})', '1:30').replaceAll('{time}', '1:30'), 'La 1:30. De la 1:30 (la 1:30)');
  assert.equal(said('pt', 'das {time} até as {time}', '1:30').replaceAll('{time}', '1:30'), 'da 1:30 até a 1:30');
});

it('leaves counts, other languages and what somebody typed alone', async () => {
  assert.equal(articleOfTime('es', 'las {count} plazas', { count: 1 }), 'las {count} plazas');
  assert.equal(articleOfTime('fr', 'pas {time}', { time: '1:05' }), 'pas {time}');
  assert.equal(articleOfTime('es', 'hola {name}', { name: 'a las 1:05' }), 'hola {name}');
  await speaking('es', () => assert.match(tr('buddy.yourSessionEndedAt', { about: 'a las 1:05', time: '1:05' }), /a las 1:05, que terminó a la 1:05/));
  await speaking('pt', () => assert.match(tr('buddy.yourSessionEndedAt', { about: 'x', time: '1:05' }), / à 1:05/));
});
