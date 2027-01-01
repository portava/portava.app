import { machineReadable } from '../machineReadable.ts';

it('prints the name, the username and the place of the page above it, and nothing else', () => {
  const lines = machineReadable({ name: 'José Ángel Muñoz', username: 'jose.m', place: 'Cebu City' }, 40);
  expect(lines).toHaveLength(2);
  for (const line of lines) {
    expect(line).toHaveLength(40);
    expect(line).toMatch(/^[A-Z0-9<]+$/);
  }
  expect(lines[0].startsWith('P<RMZMUNOZ<<JOSE<ANGEL<')).toBe(true);
  expect(lines[1].startsWith('JOSE<M<<<CEBU<CITY<')).toBe(true);
});

it('leaves out what the page does not say', () => {
  expect(machineReadable({ name: 'Drae', username: null, place: null }, 30)).toEqual(['P<RMZDRAE'.padEnd(30, '<')]);
});

it('cuts a long name at the width of the strip', () => {
  const [line] = machineReadable({ name: 'Wolfeschlegelsteinhausenbergerdorff Hubert Blaine', username: null, place: null }, 24);
  expect(line).toHaveLength(24);
});

it('never prints anything that could be taken for the number of a document', () => {
  expect(machineReadable({ name: '4820193377', username: '4820193377', place: 'Tokyo' }, 24)).toEqual(['P<RMZ'.padEnd(24, '<'), 'TOKYO'.padEnd(24, '<')]);
  expect(machineReadable({ name: 'Ana', username: 'ab1234567', place: null }, 24)[1]).toBe('AB'.padEnd(24, '<'));
  expect(machineReadable({ name: 'Ana 2', username: '99', place: null }, 24)).toEqual(['P<RMZANA'.padEnd(24, '<')]);
});
