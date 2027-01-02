import { diagnosticOptions } from "../lib/sentryPrivacy.js";
import assert from "node:assert/strict";
import { test } from "node:test";
import * as Sentry from "@sentry/node";

// Exercise the installed SDK's request integration and final serialized body.
// Use an in-memory transport only.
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
  assert.equal(client.getOptions().tracesSampleRate, 0);
  assert.deepEqual(client.getOptions().tracePropagationTargets, []);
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

test("send only a redacted crash, even with tracing requested and a transaction submitted directly", async () => {
  const previous = process.env["SENTRY_TRACES_SAMPLE_RATE"];
  process.env["SENTRY_TRACES_SAMPLE_RATE"] = "1";
  try {
    const bodies = await collect();
    assert.equal(bodies.length, 1);
    const [body] = bodies;
    assert.ok(body);
    assert.match(body, /"type":"event"/);
    assert.match(body, /TypeError/);
    assert.match(body, /Error details removed for input privacy/);
    assert.doesNotMatch(body, /PRIVATE_|"type":"transaction"|"start_timestamp"|"spans"/);
  } finally {
    if (previous === undefined) delete process.env["SENTRY_TRACES_SAMPLE_RATE"];
    else process.env["SENTRY_TRACES_SAMPLE_RATE"] = previous;
  }
});
