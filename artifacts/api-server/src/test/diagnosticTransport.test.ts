import { diagnosticOptions } from "../lib/sentryPrivacy.js";
import assert from "node:assert/strict";
import { test } from "node:test";
import * as Sentry from "@sentry/node";

// Exercise the installed SDK's request integration and final serialized body.
// There is deliberately no HTTP transport, even for the unfiltered control.
async function collect() {
  const bodies: string[] = [];
  const client = Sentry.init({
    ...diagnosticOptions,
    dsn: "https://synthetic@example.invalid/1",
    skipOpenTelemetrySetup: true,
    defaultIntegrations: false,
    integrations: [Sentry.requestDataIntegration()],
    transport: options => Sentry.createTransport(options, async ({body}) => {
      bodies.push(Buffer.from(body).toString());
      return {statusCode: 200};
    }),
  });
  assert.ok(client);
  const url = "https://example.invalid/api/invite/PRIVATE_LINK/accept?q=PRIVATE_QUERY";
  const scope = new Sentry.Scope();
  scope.setSDKProcessingMetadata({normalizedRequest: {
    url, method: "POST", query_string: "q=PRIVATE_QUERY", data: {note:"PRIVATE_INPUT"},
    headers: {authorization:"Bearer PRIVATE_AUTH",cookie:"session=PRIVATE_COOKIE",referer:url},
  }});
  scope.addBreadcrumb({category:"http", data:{url, status_code:409, method:"POST"}});
  scope.addBreadcrumb({category:"console", message:"PRIVATE_LOG", data:{arguments:["PRIVATE_LOG"]}});
  client.captureException(new TypeError("PRIVATE_ERROR"), {}, scope);
  client.captureEvent({
    type:"transaction", transaction:"POST /api/invite/PRIVATE_LINK/accept?q=PRIVATE_QUERY",
    start_timestamp:1, timestamp:2, contexts:{trace:{op:"http.server",trace_id:"b".repeat(32),span_id:"c".repeat(16),data:{"http.target":url}}},
    spans:[{op:"http.client", description:"POST "+url, trace_id:"b".repeat(32),span_id:"a".repeat(16),
      start_timestamp:1,timestamp:2, data:{"http.url":url,"url.query":"PRIVATE_QUERY","http.response.status_code":409}}],
  }, {}, scope);
  assert.ok(await client.flush(3000));
  await client.close(1000);
  return bodies;
}

const result = collect();
for (const [i, type] of ["event","transaction"].entries()) {
  test("capture useful " + type + " diagnostics without request, exception or breadcrumb content", async () => {
    const bodies = await result;
    assert.equal(bodies.length,2);
    const body = bodies.find(value => value.includes('"type":"' + type + '"'));
    assert.ok(body);
    assert.match(body, i === 0 ? /TypeError/ : /http.client/);
    assert.match(body, /POST/);
    assert.match(body, /409/);
    assert.deepEqual([...new Set(body.match(/PRIVATE_[A-Z]+/g))], []);
  });
}
