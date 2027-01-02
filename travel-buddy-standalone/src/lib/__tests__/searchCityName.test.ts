import assert from 'node:assert/strict';
import { test } from 'node:test';
import { searchCityName } from '../searchCityName.ts';

test('drops the Vietnamese city prefix the device geocoder adds', () => {
  for (const name of ['Thành phố Đà Nẵng', 'Thành Phố Đà Nẵng', 'TP. Đà Nẵng', 'Thành phố Đà Nẵng'.normalize('NFD'), ' Thành phố Đà Nẵng ']) {
    assert.equal(searchCityName(name), 'Đà Nẵng');
  }
  assert.equal(searchCityName('Thanh pho Da Nang'), 'Da Nang');
});

test('leaves every other name exactly as given', () => {
  for (const name of ['Da Nang', 'Đà Nẵng', 'Bangkok', 'New York', 'Thanh Khê', 'Tparis', '', 'Thành phố']) {
    assert.equal(searchCityName(name), name);
  }
});
