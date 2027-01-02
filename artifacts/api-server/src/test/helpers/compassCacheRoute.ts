import assert from "node:assert/strict";
import type { Request, RequestHandler, Response } from "express";
import compassRouter from "../../routes/compass.js";

export type Row = Record<string, unknown>;
export type Surface = "feed" | "section" | "frontload";
export async function invoke(surface: Surface | 'recommendations' | 'settings' | 'context' | 'me/active-reward' | 'me/context' | 'preload-manifest' | 'places/:id', expected: number | "safety" = 200, maxTier?: string, headers: Row = {}, settings: Row = {use_history:false}, only?: string): Promise<Row> {
  const method = surface === 'context' ? 'delete' : surface === 'settings' ? 'patch' : 'get';
  const path = surface === "section" ? "/compass/feed/section/:section" : `/compass/${surface}`;
  const stack = (compassRouter as unknown as {
    stack: Array<{ route?: { path: string; methods: Record<string, boolean>; stack: Array<{ handle: RequestHandler }> } }>;
  }).stack;
  const route = stack.find((layer) => layer.route?.path === path && layer.route.methods[method])?.route;
  assert.ok(route, `real router handler exists for ${path}`);
  assert.equal(route.stack.length, 1);
  const errors: unknown[] = [];
  const request = {
    method: method.toUpperCase(),
    body: surface === 'settings' ? settings : undefined,
    path,
    headers: { authorization: "Bearer cache-build-route-token" },
    params: surface === "places/:id" ? { id: only } : { section: "for_you" },
    query: surface === "recommendations" ? { surface: only ?? "passport", limit: "8" } : { tzOffsetMinutes: "0", network: "wifi", battery: "normal", maxTier, only },
    log: { info() {}, warn() {}, error: (...args: unknown[]) => errors.push(args) },
  } as unknown as Request;
  let statusCode = 200;
  let body: Row | undefined;
  const response = {
    set(name: string, value: string) { headers[name] = value; return response; },
    status(code: number) { statusCode = code; return response; },
    json(payload: Row) { body = payload; return response; },
  } as unknown as Response;
  await route.stack[0]!.handle(request, response, (error?: unknown) => {
    throw error ?? new Error("unexpected next() from terminal handler");
  });
  assert.equal(statusCode, expected === "safety" ? 200 : expected);
  assert.deepEqual(errors, [], "the normal build must finish without entering a fallback catch");
  assert.ok(body);
  if (surface === "recommendations" || method !== "get" || surface === "places/:id" || expected !== 200 || surface === "me/context" || surface === "me/active-reward" || surface === "preload-manifest") return body;
  if (surface === "frontload") {
    assert.equal(body.maxTier, maxTier === "0" ? 0 : 3);
    for (const tier of ["tier0", "tier1", "tier2", "tier3"]) assert.ok(Array.isArray(body[tier]));
  } else {
    assert.equal(body.fallback, false);
    assert.ok(Array.isArray(body.sections));
  }
  return body;
}
