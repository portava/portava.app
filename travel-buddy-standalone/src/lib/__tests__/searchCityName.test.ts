import assert from 'node:assert/strict';
import { test } from 'node:test';
import { searchCityName } from '../searchCityName.ts';

test('drops the Vietnamese city prefix the device geocoder adds', () => {
  for (const name of ['Thành phố Đà Nẵng', 'Thành Phố Đà Nẵng', 'TP. Đà Nẵng', 'Thành phố Đà Nẵng'.normalize('NFD'), ' Thành phố Đà Nẵng ']) {
    assert.equal(searchCityName(name), 'Đà Nẵng');
  }
  assert.equal(searchCityName('Thanh pho Da Nang'), 'Da Nang');
});

test('knows the cities of the app by the names that phones in other languages have for them', () => {
  const names = { 'Da Nang': ['다낭시', '다낭', '다낭시'.normalize('NFD'), '岘港市', '峴港', 'دا نانغ'], Hanoi: ['하노이', '河内市', 'هانوي', 'Hanói', 'Hanoï', 'ハノイ', 'ฮานอย'], 'Hoi An': ['호이안', '会安', 'ホイアン', 'ฮอยอัน'], 'Ho Chi Minh City': ['호찌민시', '胡志明市', 'ホーチミン市', 'นครโฮจิมินห์', 'Hô Chi Minh-Ville', 'Ciudad Ho Chi Minh', 'Cidade de Ho Chi Minh'] };
  for (const [stored, given] of Object.entries(names)) for (const name of given) assert.equal(searchCityName(name), stored, name);
  for (const name of ['나트랑시', '芽庄市', '서울특별시', ' 上海 ', 'ニャチャン', 'กรุงเทพ', 'Hanover', 'Hà Nội', 'Ciudad de México']) assert.equal(searchCityName(name), name);
});

test('leaves every other name exactly as given', () => {
  for (const name of ['Da Nang', 'Đà Nẵng', 'Bangkok', 'New York', 'Thanh Khê', 'Tparis', '', 'Thành phố']) {
    assert.equal(searchCityName(name), name);
  }
});
