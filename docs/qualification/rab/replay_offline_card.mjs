// Two independent app-runtime processes with a file-backed stand-in for the native device vault.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { registerHooks } from "node:module";

if (!process.argv[2]) {
  const dir = mkdtempSync(join(tmpdir(), "rab-offline-card-"));
  for (const phase of ["save", "relaunch"]) {
    execFileSync(process.execPath, [process.argv[1], phase, dir], { stdio: "inherit" });
  }
} else {
  const [phase, dir] = process.argv.slice(2);
  const vault = join(dir, "vault.mjs");
  if (phase === "save")
    writeFileSync(
      vault,
      `
    import {readFile,writeFile,unlink} from 'node:fs/promises';
    const file=k=>new URL('./'+encodeURIComponent(k),import.meta.url);
    export const WHEN_UNLOCKED_THIS_DEVICE_ONLY=1;
    export async function getItemAsync(k){try{return await readFile(file(k),'utf8')}catch(e){if(e.code==='ENOENT')return null;throw e;}}
    export const setItemAsync=(k,v)=>writeFile(file(k),v,{mode:0o600});
    export async function deleteItemAsync(k){try{await unlink(file(k));}catch(e){if(e.code!=='ENOENT')throw e;}}
  `,
    );
  registerHooks({
    resolve(specifier, context, next) {
      return specifier === "expo-secure-store"
        ? { url: pathToFileURL(vault).href, shortCircuit: true }
        : next(specifier, context);
    },
  });
  globalThis.fetch = () => {
    throw new Error("Offline rehearsal attempted a network call");
  };
  const store = await import("../../../travel-buddy-standalone/src/services/rabMeetingCard.ts");
  const user = "fixture-traveler";
  if (phase === "save") {
    const b = {
      id: randomUUID(),
      requestId: randomUUID(),
      quoteVersion: 2,
      generation: 1,
      startsAt: new Date(Date.now() + 3600000).toISOString(),
      durationH: 1,
      viewerIsTraveler: true,
      travelerId: user,
      meetingCardViewerId: user,
      meetingPlace: "Station entrance",
      timeZone: "UTC",
      status: "scheduled",
      notes: "private",
      totalMinor: 8800,
      meetupCode: "secret",
    };
    assert.equal(await store.updateMeetingCard(user, b, true), true);
    writeFileSync(join(dir, "expected"), b.id);
  } else {
    const card = await store.readMeetingCard(user);
    assert.equal(card.bookingId, readFileSync(join(dir, "expected"), "utf8"));
    assert.equal(card.place, "Station entrance");
    assert.deepEqual(
      Object.keys(card).sort(),
      ["bookingId", "requestId", "generation", "place", "zone", "startsAt", "checkedAt", "expiresAt"].sort(),
    );
    assert.equal(await store.readMeetingCard("fixture-other"), null);
    await store.forgetMeetingCard(user);
    assert.equal(await store.readMeetingCard(user), null);
  }
  console.log(phase + " passed in process " + process.pid);
}
