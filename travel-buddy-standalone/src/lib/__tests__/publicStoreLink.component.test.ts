import { publicStoreLink } from '../publicOwnerLink.ts';

it('admits public HTTPS paths without appending account data', () => {
  const link = 'https://legal.privacy-fixture.com/en/privacy-policy';
  expect(publicStoreLink(link)).toBe(link);
});

it.each([
  undefined, '', 'not a URL', 'http://legal.privacy-fixture.com', 'javascript:alert(1)',
  'https://localhost', 'https://user:pw@policy.privacy-fixture.com', 'https://127.1', 'https://[::1]/',
  'https://localhost.local', 'https://policy.test', 'https://support.example.com', 'https://example.net/',
  'https://host.invalid/', 'https://legal.privacy-fixture.com:9000', 'https://invalid..com/',
  'https://legal.privacy-fixture.com/#token', 'https://legal.privacy-fixture.com/?token=abc',
  'https://legal.privacy-fixture.com/a b', 'https://legal.privacy-fixture.com/\nprivate',
])('hides missing, local or non-public destinations (%s)', value => {
  expect(publicStoreLink(value)).toBeNull();
});
