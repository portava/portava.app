import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { browserDisplayHost, classifyBrowserLink, isBrowserDownloadUrl } from '../browserLinkPolicy.ts';

describe('browser content link policy', () => {
  it('normalizes HTTP/HTTPS without hiding an insecure connection or a non-default port', () => {
    assert.deepEqual(classifyBrowserLink('HTTPS://WWW.Example.COM:443/a%20page?b=2#part'), {
      kind: 'web', url: 'https://www.example.com/a%20page?b=2#part', host: 'www.example.com', secure: true,
    });
    assert.deepEqual(classifyBrowserLink('http://example.com:8080'), {
      kind: 'web', url: 'http://example.com:8080/', host: 'example.com:8080', secure: false,
    });
    assert.equal(classifyBrowserLink('https://[2001:db8::1]/').kind, 'web');
  });

  it('adds HTTPS only for an explicit www prefix', () => {
    assert.deepEqual(classifyBrowserLink('www.example.com/path'), {
      kind: 'web', url: 'https://www.example.com/path', host: 'www.example.com', secure: true,
    });
    for (const raw of ['example.com', '//example.com/path', '/u/ana', 'https:example.com', 'https:/example.com', 'https:///example.com', 'www.', 'www..com']) {
      assert.equal(classifyBrowserLink(raw).kind, 'blocked', raw);
    }
  });

  it('normalizes international domain names to the same ASCII loaded and displayed host', () => {
    const cases: Array<[string, string]> = [
      ['ẩmthực.vn', 'xn--mthc-9r5art.vn'],
      ['例え.テスト', 'xn--r8jz45g.xn--zckzah'],
      ['bücher.example', 'xn--bcher-kva.example'],
      ['أهلا.example', 'xn--igbi0gl.example'],
      ['faß.de', 'xn--fa-hia.de'],
    ];
    for (const [unicode, ascii] of cases) {
      const raw = `https://${unicode}:8443/guide?day=2`;
      const result = classifyBrowserLink(raw);
      assert.deepEqual(result, {
        kind: 'web', url: `https://${ascii}:8443/guide?day=2`, host: `${ascii}:8443`, secure: true,
      });
      assert.equal(browserDisplayHost(raw), `${ascii}:8443`);
      if (result.kind === 'web') {
        assert.equal(browserDisplayHost(result.url), result.host);
        assert.deepEqual(classifyBrowserLink(result.url), result, 'rechecking the normalized URL is stable');
      }
    }
  });

  it('refuses invalid IDNA labels, Bidi order, joiners and excessive DNS lengths', () => {
    const invalidHosts = [
      'aא.example', 'אa.example', 'xn--ab-m1t.example', 'xn--a.example', 'xn--.example',
      '\u0301a.example', 'a\u200db.example', 'bad_label.example', 'ab--cd.example',
      `${'a'.repeat(64)}.example`, `${'é'.repeat(64)}.example`,
      `${'a'.repeat(63)}.${'b'.repeat(63)}.${'c'.repeat(63)}.${'d'.repeat(63)}`,
    ];
    for (const host of invalidHosts) {
      assert.equal(classifyBrowserLink(`https://${host}/guide`).kind, 'blocked', host);
      assert.equal(browserDisplayHost(`https://${host}/guide`), '', host);
    }
  });

  it('refuses Unicode spellings that normalize onto a trusted app host', () => {
    for (const host of ['ｒｕｍａｚｉ.com', 'rumazi。com', 'ｗｗｗ.rumazi.com', 'www。rumazi.com', 'ｐｏｒｔａｖａ.replit.app']) {
      assert.equal(classifyBrowserLink(`https://${host}/u/ana`).kind, 'blocked', host);
    }
  });

  it('refuses whitespace, control characters, backslashes and ambiguous URL encodings', () => {
    for (const raw of [
      '', ' https://example.com', 'https://example.com ', 'https://example.com/a b',
      'https:\\example.com', 'https://example.com\\@rumazi.com/u/ana',
      'java\tscript:alert(1)', 'https://exam\nple.com', 'https://example.com/\u0000',
      'https://example.com/\u0085', 'https://example.com/\u202e', 'https://example.com/\u200b',
      'https://example.com/%0a', 'https://example.com/%5C', 'https://example.com/%E2%80%AE',
      'https://example.com/%', 'https://example.com/%zz', 'https://example.com/%FF',
    ]) assert.equal(classifyBrowserLink(raw).kind, 'blocked', raw);
  });

  it('rejects credentials and authority tricks before native or web navigation', () => {
    for (const raw of [
      'https://user:password@example.com/', 'https://user@rumazi.com/u/ana',
      'https://rumazi.com@evil.example/u/ana', 'https://@rumazi.com/u/ana',
      'https://www.rumazi.com@evil.example/u/ana', 'https://%77ww.rumazi.com/u/ana',
      'https://%72umazi.com/u/ana', 'https://example..com/', 'https://-example.com/',
      'travelbuddy://user:password@u/ana', 'travelbuddy://@u/ana', 'travelbuddy://%75/ana',
    ]) assert.equal(classifyBrowserLink(raw).kind, 'blocked', raw);
  });

  it('keeps exact trusted HTTPS public links native, including canonical share parameters', () => {
    const cases: Array<[string, string]> = [
      ['HTTPS://RUMAZI.COM:443/u/ana?stamp=stamp_123&utm_source=chat#anything', '/u/ana?stamp=stamp_123'],
      ['https://portava.replit.app/posts/post-123', '/posts/post-123'],
      ['https://rumazi.com/trips/trip-123/', '/trips/trip-123'],
      ['https://rumazi.com/event/event-123?share=share_token', '/event/event-123?share=share_token'],
      ['https://rumazi.com/invite/invite_token', '/invite/invite_token'],
      ['https://rumazi.com/passport/@ana?via=qr', '/passport/@ana?via=qr'],
      ['https://rumazi.com/passport/event/event_token', '/passport/event/event_token'],
      ['https://rumazi.com/media-viewer/media-123', '/media-viewer/media-123'],
    ];
    for (const [raw, path] of cases) {
      const result = classifyBrowserLink(raw);
      assert.equal(result.kind, 'internal', raw);
      if (result.kind === 'internal') assert.equal(result.path, path, raw);
    }
  });

  it('routes the exact www alias with the same sanitized share path as the canonical site', () => {
    for (const [suffix, path] of [
      ['/invite/invite_1?token=other&redirect=/admin#open-rumazi', '/invite/invite_1'],
      ['/posts/post-1/', '/posts/post-1'],
      ['/u/ana?stamp=sample&via=qr&username=other', '/u/ana?stamp=sample&via=qr'],
      ['/event/event-1?share=original&utm_medium=chat', '/event/event-1?share=original'],
    ]) {
      for (const origin of ['https://rumazi.com', 'https://www.rumazi.com', 'HTTPS://WWW.RUMAZI.COM:443', 'www.rumazi.com']) {
        const raw = origin + suffix;
        const link = classifyBrowserLink(raw);
        assert.equal(link.kind, 'internal', raw);
        if (link.kind === 'internal') assert.equal(link.path, path, raw);
      }
    }
    assert.equal(browserDisplayHost('https://www.rumazi.com/u/ana'), 'www.rumazi.com');
  });

  it('recognizes only the explicit public entity route families', () => {
    for (const family of ['post', 'posts', 'trip', 'trips', 'event', 'place', 'memory', 'stamp', 'gems', 'shared-moments', 'buddy', 'plan', 'media-viewer', 'invite']) {
      const raw = `https://rumazi.com/${family}/public-id`;
      const result = classifyBrowserLink(raw);
      assert.equal(result.kind, 'internal', raw);
      if (result.kind === 'internal') assert.equal(result.path, `/${family}/public-id`);
    }
  });

  it('does not promote lookalike hosts, untrusted ports, HTTP, or different path casing', () => {
    for (const raw of [
      'https://rumazi.com.evil.example/u/ana', 'https://evilrumazi.com/u/ana',
      'https://evil.rumazi.com/u/ana', 'https://www.rumazi.com.evil.example/u/ana',
      'https://www.rumazi.com./u/ana', 'https://www.portava.replit.app/u/ana',
      'https://www.rumazi.com:8443/u/ana', 'http://www.rumazi.com/u/ana',
      'https://rumazi.com./u/ana', 'https://rumazı.com/u/ana',
      'https://portava.replit.app.evil.example/u/ana', 'https://portava.app/u/ana',
      'https://travelbuddy.app/u/ana', 'https://rumazi.com:8443/u/ana',
      'http://rumazi.com/u/ana', 'https://rumazi.com/U/ana',
    ]) assert.equal(classifyBrowserLink(raw).kind, 'web', raw);
  });

  it('leaves unknown and private app paths on the website', () => {
    for (const path of [
      '/', '/admin', '/settings', '/profile/edit', '/(tabs)/wall', '/new-feature/123',
      '/u', '/u/ana/settings', '/u//ana', '/trip/new', '/trip/edit', '/trip/chat',
      '/trip/join-requests', '/trip/id/recap', '/memory/new', '/memory/edit',
      '/memory/saved', '/gems/submit', '/gems/become-guide', '/passport/share',
      '/passport/plans', '/passport/event', '/passport/country/FR',
      '/posts/a%2Fb', '/%75/ana', '/invite/token/extra',
      '/constructor/item', '/__proto__/item', '/event/id?share=one&share=two',
    ]) {
      for (const host of ['rumazi.com', 'www.rumazi.com']) {
        assert.equal(classifyBrowserLink(`https://${host}${path}`).kind, 'web', path);
      }
    }
  });

  it('does not allow path normalization or native query parameters to widen the route allowlist', () => {
    for (const raw of [
      'https://rumazi.com/admin/../u/ana', 'https://rumazi.com/u/%2e%2e/admin',
      'https://example.com/a/./b', 'travelbuddy://passport/ignored/../@ana',
      'travelbuddy://passport/ignored/%2E%2E/@ana',
    ]) assert.equal(classifyBrowserLink(raw).kind, 'blocked', raw);
    const result = classifyBrowserLink('https://rumazi.com/trip/trip-id?id=other&redirect=%2Fadmin#access_token=irrelevant');
    assert.equal(result.kind, 'internal');
    if (result.kind === 'internal') assert.equal(result.path, '/trip/trip-id');
    for (const raw of [
      'https://rumazi.com/event/event-id?share=first&share=second',
      'https://rumazi.com/u/ana?stamp=bad%2Fid', 'https://rumazi.com/u/ana?via=other',
    ]) assert.equal(classifyBrowserLink(raw).kind, 'web', raw);
  });

  it('supports only the registered custom scheme and known public paths', () => {
    const cases: Array<[string, string]> = [
      ['travelbuddy://passport/@ana?stamp=stamp-1&via=qr', '/passport/@ana?stamp=stamp-1&via=qr'],
      ['TRAVELBUDDY://u/ana', '/u/ana'],
      ['travelbuddy:///invite/token-1', '/invite/token-1'],
      ['travelbuddy://passport/event/token-1', '/passport/event/token-1'],
      ['travelbuddy://stamp/stamp-1', '/stamp/stamp-1'],
    ];
    for (const [raw, path] of cases) {
      const result = classifyBrowserLink(raw);
      assert.equal(result.kind, 'internal', raw);
      if (result.kind === 'internal') assert.equal(result.path, path);
    }
    for (const raw of [
      'travelbuddy://settings', 'travelbuddy://admin/users', 'travelbuddy://trip/new',
      'travelbuddy://u:444/ana', 'travelbuddy:/u/ana', 'travelbuddy:////u/ana',
      'travelbuddy://unknown/item', 'rumazi://u/ana', 'portava://u/ana',
      'exp://localhost/--/u/ana', 'exps://localhost/--/u/ana',
    ]) assert.equal(classifyBrowserLink(raw).kind, 'blocked', raw);
  });

  it('keeps OAuth and recovery callbacks out of content navigation', () => {
    for (const base of ['https://rumazi.com/', 'https://www.rumazi.com/', 'https://portava.replit.app/', 'travelbuddy://', 'travelbuddy:///']) {
      for (const path of ['auth/callback?code=fixture', 'update-password?code=fixture', 'sign-in', '(auth)/update-password#access_token=fixture', 'account-access']) {
        assert.equal(classifyBrowserLink(`${base}${path}`).kind, 'blocked', `${base}${path}`);
      }
    }
    assert.equal(classifyBrowserLink('https://example.com/auth/callback').kind, 'web');
    assert.equal(classifyBrowserLink('https://rumazi.com/invite/token?code=invite-code').kind, 'internal');
  });

  it('offers safe telephone, email and SMS links as explicit external handoffs', () => {
    for (const raw of [
      'tel:+1-212-555-0100', 'TEL:+12125550100;ext=123',
      'mailto:hello@example.com', 'mailto:one@example.com,two@example.com?subject=Trip%20plans&body=Hello%20there',
      'mailto:hello@example.com?cc=other@example.com&bcc=third@example.com',
      'sms:+12125550100', 'sms:+12125550100,+12125550101?body=See%20you%20soon',
    ]) {
      const result = classifyBrowserLink(raw);
      assert.equal(result.kind, 'external', raw);
      if (result.kind === 'external') assert.equal(result.url, new URL(raw).toString());
    }
  });

  it('refuses malformed contact links and header or dial-code injection', () => {
    for (const raw of [
      'tel:', 'tel://+12125550100', 'tel:*123%23', 'tel:+12125550100?body=anything',
      'tel:+12125550100;ext=abc', 'sms:', 'sms:+12125550100?launch=other',
      'sms:+12125550100?body=one&body=two', 'mailto:', 'mailto:someone',
      'mailto://hello@example.com', 'mailto:hello@example.com?to=other@example.com',
      'mailto:hello@example.com?subject=hi%0d%0aBcc:other@example.com',
      'mailto:hello@example.com?cc=not-an-email', 'mailto:hello@example.com#other',
    ]) assert.equal(classifyBrowserLink(raw).kind, 'blocked', raw);
  });

  it('checks redirect destinations independently of a valid starting page', () => {
    assert.equal(classifyBrowserLink('https://example.com/?next=javascript%3Aalert(1)').kind, 'web');
    for (const target of [
      'javascript:alert(1)', 'JaVaScRiPt:alert(1)', 'data:text/html,hello',
      'blob:https://example.com/id', 'file:///etc/passwd', 'about:blank',
      'intent://example.com/#Intent;scheme=https;end', 'market://details?id=anything',
      'ftp://example.com/file', 'telprompt:+12125550100',
    ]) assert.equal(classifyBrowserLink(target).kind, 'blocked', target);
  });
});

describe('browser presentation helpers', () => {
  it('shows the actual normalized host and port without exposing credentials or a deceptive path', () => {
    assert.equal(browserDisplayHost('https://WWW.Example.COM:8443/rumazi.com'), 'www.example.com:8443');
    assert.equal(browserDisplayHost('https://rumazi.com/u/ana'), 'rumazi.com');
    assert.equal(browserDisplayHost('https://bücher.example/path'), 'xn--bcher-kva.example');
    for (const raw of ['not a URL', 'mailto:hello@example.com', 'https://user:secret@example.com', 'javascript:alert(1)']) {
      assert.equal(browserDisplayHost(raw), '', raw);
    }
  });

  it('recognizes document/archive URL paths without guessing a response content type', () => {
    for (const raw of ['https://example.com/menu.PDF?token=abc', 'https://example.com/file%2Ezip', 'http://example.com/itinerary.ics']) {
      assert.equal(isBrowserDownloadUrl(raw), true, raw);
    }
    for (const raw of ['https://example.com/article?name=menu.pdf', 'https://example.com/photo.jpg', 'https://example.com/download', 'file:///menu.pdf', 'https://user:secret@example.com/file.pdf']) {
      assert.equal(isBrowserDownloadUrl(raw), false, raw);
    }
  });
});
