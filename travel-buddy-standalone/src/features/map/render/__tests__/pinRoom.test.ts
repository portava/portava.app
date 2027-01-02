import test from 'node:test';
import assert from 'node:assert/strict';
import { toScreen } from '../collision.ts';
import { centreForPin, pinIsCovered, type PinRoom } from '../pinRoom.ts';

const room: PinRoom = { top: 297, bottom: 391, height: 843 };
const pin = { lat: 30.297, lng: -97.725 };
const place = (centre: { lat: number; lng: number }, zoom: number) => toScreen(pin.lat, pin.lng, { center: centre, zoom, width: 390, height: 843 });
const near = (a: number, b: number) => assert.ok(Math.abs(a - b) < 1e-3, `${a} is not ${b}`);

test('the pin stands in the middle of the free strip, straight above its place before', () => {
  for (const zoom of [3, 10, 14, 17.5]) {
    const at = place(centreForPin(pin, zoom, 0, room), zoom);
    near(at.x, 195); near(at.y, 344);
  }
});

test('on a turned map too', () => {
  for (const turn of [45, 90, 180, 270]) {
    const centre = centreForPin(pin, 14, turn, room), at = place(centre, 14), t = (turn * Math.PI) / 180;
    const dx = at.x - 195, dy = at.y - 421.5;
    near(dx * Math.cos(t) + dy * Math.sin(t), 0);
    near(-dx * Math.sin(t) + dy * Math.cos(t), 344 - 421.5);
    assert.equal(pinIsCovered(pin, { ...centre, zoom: 14 }, turn, room), false);
  }
});

test('a pin in the middle of the screen is covered, one in the strip is not', () => {
  assert.equal(pinIsCovered(pin, { ...pin, zoom: 14 }, 0, room), true);
  assert.equal(pinIsCovered(pin, { ...centreForPin(pin, 14, 0, room), zoom: 14 }, 0, room), false);
  assert.equal(pinIsCovered(pin, { ...pin, zoom: 14 }, 0, { ...room, bottom: 600 }), false);
});

test('without a strip that holds a pin the camera goes to the pin itself, and no tap moves it', () => {
  const none = { ...room, bottom: 320 };
  assert.deepEqual(centreForPin(pin, 14, 0, none), pin);
  assert.equal(pinIsCovered(pin, { ...pin, zoom: 14 }, 0, none), false);
});
