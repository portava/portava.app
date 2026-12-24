import { dispatchApi } from '../dispatchApi.ts';
const original = globalThis.fetch;
const originalRequest = globalThis.Request;
afterEach(() => { globalThis.fetch = original; globalThis.Request = originalRequest; });
it('accepts only the URL prepared by native fetch for a no-store profile', async () => {
  const url = 'https://example.org/api/users/demo/passport';
  globalThis.Request = require('whatwg-fetch').Request;
  const fetchMock = jest.fn(async (url: string, init: RequestInit) => ({ url: new Request(url, init).url, ok:true }));
  Object.assign(fetchMock, {polyfill:true});
  globalThis.fetch = fetchMock as unknown as typeof fetch;
  await expect(dispatchApi(url,{cache:'no-store'})).resolves.toMatchObject({ok:true});
  expect(fetchMock.mock.calls[0][0]).toMatch(/\?_=\d+$/);
  fetchMock.mockImplementation(async(request:string)=>({url: request+'&other=1',ok:true}));
  await expect(dispatchApi(url,{cache:'no-store'})).rejects.toThrow('redirected');
});
