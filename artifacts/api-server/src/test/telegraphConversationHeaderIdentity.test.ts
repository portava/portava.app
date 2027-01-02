/**
 * census-telegraph T295 (§45c, verifier finding 8) — the DM header's identity is
 * the SERVER's projection of the other person, not a raw `profiles` read.
 *
 * THE LEAK THIS CLOSES. `app/messages/[id].tsx` read `profiles` directly
 * (`name, handle, avatar_url, city`) for the direct-thread header and drew
 * `name` — while every server projection of a person to someone else hides the
 * name unless they chose to show it (`profile_privacy_settings.show_real_name`,
 * lib/publicIdentity.ts; GET /me/threads applies it to the same people). The
 * `profiles_select` policy lets a client read a non-private profile's name, so
 * the client skipping the rule was a leak, not only a layering violation.
 *
 * WHAT IS EXERCISED: the real GET /threads/:id/conversation-header over the
 * certification harness.
 *   - name hidden unless show_real_name; handle and avatar always;
 *   - show_real_name true: the name;
 *   - an unreadable privacy read hides the name (fails closed);
 *   - an unreadable profiles read: identity null, the header still answers;
 *   - no `city` is projected (no server identity rule makes it public).
 * And one structural pin beside the behaviour: neither conversation screen
 * reads a table directly any more (the header's `profiles` read was the last
 * `.from(` on either), so the leak cannot come back as a second raw read.
 *
 * Run: SUPABASE_URL=http://127.0.0.1:9 SUPABASE_SERVICE_ROLE_KEY=dummy \
 *        node --import tsx/esm --test src/test/telegraphConversationHeaderIdentity.test.ts
 */
import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url"; import { stripComments } from "../domain/telegraph/policies/conversationMemoryBoundary.js";
import { dirname, resolve } from "node:path";

import { _setTestClient } from "../lib/http.js";
import telegraphSharedContextRouter from "../routes/telegraphSharedContext.js";
import { makeFakeClient, startRouter, call, type FakeDbOptions, type RouterHarness } from "./telegraphCertificationHarness.js";

const ALICE = "aaaaaaaa-0000-4000-8000-000000000001"; // the viewer
const BOB = "bbbbbbbb-0000-4000-8000-000000000002"; // the other person
const DM = "dddddddd-0000-4000-8000-00000000000d";

function seed(showRealName: boolean | null): Record<string, any[]> {
  return {
    feature_flags: [],
    message_threads: [{ id: DM, thread_type: "direct", trip_id: null, circle_owner_id: null }],
    message_thread_members: [
      { thread_id: DM, user_id: ALICE, left_at: null },
      { thread_id: DM, user_id: BOB, left_at: null },
    ],
    profiles: [
      { id: ALICE, handle: "alice", name: "Alice Real", avatar_url: null, city: "Hue" },
      { id: BOB, handle: "bob", name: "Robert Realname", avatar_url: "post-media/b/avatar.jpg", city: "Da Nang" },
    ],
    profile_privacy_settings: showRealName === null ? [] : [{ user_id: BOB, show_real_name: showRealName }],
  };
}

let h: RouterHarness;
before(async () => { h = await startRouter(telegraphSharedContextRouter); });
after(async () => { _setTestClient(null, false); await h.close(); });

async function header(tables: Record<string, any[]>, opts?: FakeDbOptions) {
  _setTestClient(makeFakeClient(tables, opts), true);
  const r = await call(h.base, "GET", `/threads/${DM}/conversation-header`, ALICE);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  return r.body as { participants: Array<{ userId: string; identity: { handle: string | null; name: string | null; avatarUrl: string | null } | null }> };
}

describe("T295 — the DM header identity is the server's projection", () => {
  it("no privacy row (the default): handle and avatar, NO name", async () => {
    const b = await header(seed(null));
    const p = b.participants[0]!;
    assert.equal(p.userId, BOB);
    assert.deepEqual(p.identity, { handle: "bob", name: null, avatarUrl: "post-media/b/avatar.jpg" });
    assert.ok(!JSON.stringify(b).includes("Robert Realname"), "the hidden name reached the client");
  });

  it("show_real_name false: still no name", async () => {
    const b = await header(seed(false));
    assert.equal(b.participants[0]!.identity!.name, null);
  });

  it("show_real_name true: the name", async () => {
    const b = await header(seed(true));
    assert.equal(b.participants[0]!.identity!.name, "Robert Realname");
  });

  it("an unreadable privacy read hides the name — it never defaults to showing it", async () => {
    const b = await header(seed(true), { errors: { profile_privacy_settings: { message: "privacy unreadable" } } });
    assert.equal(b.participants[0]!.identity!.name, null);
    assert.equal(b.participants[0]!.identity!.handle, "bob");
  });

  it("an unreadable profiles read: identity null, and the header still answers", async () => {
    // afterOps 1: requireUser's own profiles read (account standing) is the first and must succeed,
    // or this case would prove a refusal that came from somewhere else.
    const b = await header(seed(true), { errors: { profiles: { message: "profiles unreadable", afterOps: 1 } } });
    assert.equal(b.participants[0]!.identity, null);
  });

  it("no city is projected — no server identity rule makes it public", async () => {
    const b = await header(seed(true));
    const wire = JSON.stringify(b);
    assert.ok(!wire.includes("Da Nang") && !wire.includes("\"city\""), wire);
  });
});

describe("re-verification 4 — the header identity follows the profile read rule (block, privacy), failing closed", () => {
  // The client read this replaced went through `profiles_select`: a profile is
  // readable by its owner, or when it is not private and no block stands either
  // way, or when no block stands and the two are friends. The endpoint reads with
  // the service client, so it applies that rule itself.
  const withRows = (over: Record<string, any[]>) => ({ ...seed(true), ...over });
  const identityOf = (b: Awaited<ReturnType<typeof header>>) => b.participants[0]!.identity;

  it("a block EITHER WAY withholds the identity — the other person's handle and avatar are not shown", async () => {
    for (const blocks of [[{ blocker_id: BOB, blocked_id: ALICE }], [{ blocker_id: ALICE, blocked_id: BOB }]]) {
      const b = await header(withRows({ blocks }));
      assert.equal(identityOf(b), null, JSON.stringify(b));
      assert.ok(!JSON.stringify(b).includes("\"bob\""), "the handle crossed the block");
    }
  });

  it("an unreadable blocks read withholds the identity — 'could not check' is not 'no block'", async () => {
    const b = await header(withRows({ blocks: [] }), { errors: { blocks: { message: "blocks unreadable" } } });
    assert.equal(identityOf(b), null);
  });

  it("only the SECOND block read ('has the other person blocked me?') is unreadable: the identity is still withheld", async () => {
    // Verification of a58aa01d3f, finding 6 (adopted from its probe
    // `__verifier_headerPartialBlockRead`): the case above fails BOTH reads, so a
    // decision that dropped one half of the block state stayed green. afterOps 1
    // lets the first `blocks` read succeed and fails the second.
    const b = await header(withRows({ blocks: [{ blocker_id: BOB, blocked_id: ALICE }] }),
      { errors: { blocks: { message: "blocks: second read timeout", ops: ["select"], afterOps: 1 } } });
    assert.equal(identityOf(b), null, `identity shown while the blocked-me read failed: ${JSON.stringify(identityOf(b))}`);
  });

  it("a PRIVATE profile is withheld from a non-friend", async () => {
    const b = await header(withRows({ blocks: [], profiles: [
      { id: ALICE, handle: "alice", name: "Alice Real", avatar_url: null, is_private: false },
      { id: BOB, handle: "bob", name: "Robert Realname", avatar_url: "post-media/b/avatar.jpg", is_private: true },
    ], user_friendships: [] }));
    assert.equal(identityOf(b), null);
  });

  it("CONTROL: a private profile is shown to a friend (either column order)", async () => {
    for (const f of [{ user_a: ALICE, user_b: BOB }, { user_a: BOB, user_b: ALICE }]) {
      const b = await header(withRows({ blocks: [], profiles: [
        { id: ALICE, handle: "alice", name: "Alice Real", avatar_url: null, is_private: false },
        { id: BOB, handle: "bob", name: "Robert Realname", avatar_url: "post-media/b/avatar.jpg", is_private: true },
      ], user_friendships: [f] }));
      assert.equal(identityOf(b)?.handle, "bob", JSON.stringify(f));
    }
  });

  it("a private profile with an unreadable friendships read is withheld", async () => {
    const b = await header(withRows({ blocks: [], profiles: [
      { id: ALICE, handle: "alice", name: "Alice Real", avatar_url: null, is_private: false },
      { id: BOB, handle: "bob", name: "Robert Realname", avatar_url: null, is_private: true },
    ] }), { errors: { user_friendships: { message: "friendships unreadable" } } });
    assert.equal(identityOf(b), null);
  });

  it("CONTROL: no block, not private — the identity is shown", async () => {
    const b = await header(withRows({ blocks: [] }));
    assert.equal(identityOf(b)?.handle, "bob");
  });
});

describe("T295 — the two conversation screens read no table directly", () => {
  const REPO = resolve(dirname(fileURLToPath(import.meta.url)), "../../../..");
  for (const rel of ["travel-buddy-standalone/app/messages/[id].tsx", "travel-buddy-standalone/src/components/GroupChatScreen.tsx"]) {
    it(`${rel} has no supabase .from( read`, () => {
      const src = readFileSync(resolve(REPO, rel), "utf8");
      const hits = src.split("\n").map((l, i) => [i + 1, l] as const).filter(([, l]) => /\.from\(\s*['"`]/.test(l) && !/^\s*(\/\/|\*)/.test(l));
      assert.deepEqual(hits, [], `raw table reads on a conversation screen: ${JSON.stringify(hits)}`);
    });
  }
});

describe("T372 / T305 — the Shared Context Rail is mounted on both conversation screens, gated by nothing but the thread id", () => {
  // Verification of a58aa01d3f, finding 4 (census-telegraph §45.1, §45f). The
  // rail's behaviour is proven where it lives (T13–T21; SharedContextRail's own
  // component suite) and its route is not flag-gated; what no test pinned was
  // that the two screens MOUNT it. This pins the mount and its only condition:
  //   - the screen imports the rail from the Telegraph feature;
  //   - exactly one live (non-comment) JSX line mounts it, and that line's
  //     condition is the thread id and nothing else — no flag, no state;
  //   - that line sits at the same JSX depth as the screen's message list, i.e.
  //     it is a sibling of the conversation itself, not nested in a branch.
  // The group screen mounts the rail through GroupSharedContext (f41ab7719), which
  // adds the open/expand handlers. Its own mount is pinned the same way, and the
  // last test here pins that the wrapper renders the rail with no condition.
  // In the direct chat that line stands in `strips`, which CoordinationPanel draws
  // around its own plan: the tests below pin that the panel draws it in every case.
  // The line itself cannot show a wrapper or a condition opened on an EARLIER line, so
  // `onPage` pins what stands on both sides of it: the header and the message list.
  // DOES NOT COVER: a condition computed elsewhere and hidden in `id`.
  const REPO = resolve(dirname(fileURLToPath(import.meta.url)), "../../../..");
  const read = (rel: string) => readFileSync(resolve(REPO, "travel-buddy-standalone", rel), "utf8");
  const RAIL_IMPORT = /^import \{[^}]*\bSharedContextRail\b[^}]*\} from '[^']*features\/telegraph\/index\.ts';/;
  // It may share its line with imports before it, and with nothing else.
  const GROUP_IMPORT = /^(?:import \{[^}]*\} from '[^']*'; )*import \{[^}]*\bGroupSharedContext\b[^}]*\} from '[^']*features\/telegraph\/sharedContext\/ConversationContext\.tsx';/;
  /**
   * Both screens keep what stands above the messages in one place, <StripPlace>: the safety bar is its `safety`, and the
   * rail is among its children. This takes such a line apart: its indent, the value of `safety` up to ITS closing brace,
   * and all that follows. So nothing can hide between the two behind a `: null}` of its own.
   */
  const stripPlace = (text: string): { indent: string; safety: string; rest: string } | null => {
    const open = /^(\s*)<StripPlace urgent=\{safetyQuiet\} safety=\{/.exec(text);
    if (!open) return null;
    let depth = 1, i = open[0].length;
    for (; i < text.length && depth > 0; i++) depth += text[i] === "{" ? 1 : text[i] === "}" ? -1 : 0;
    return { indent: open[1]!, safety: text.slice(open[0].length, i - 1), rest: text.slice(i) };
  };
  // Behind the connection banner and, in the direct chat, exactly these two slots. Another wrapper, another slot or a
  // second condition before the rail fails.
  const DIRECT = {
    safety: /^id \? <>\{outcome\}<SafetyModeBar threadId=\{id\} [^\n]*\/>\{ask\}<\/> : null$/,
    rest: /^><TelegraphConnectionBanner \/>(?:\{\/\*[^*\n]*\*\/\})?\{detailsRetry\}\{bookingHeader\}\{id \? <SharedContextRail threadId=\{id\}[ />]/,
  };
  const GROUP = {
    safety: /^thread\?\.id \? <SafetyModeBar threadId=\{thread\.id\} [^\n]*\/> : null$/,
    rest: /^><TelegraphConnectionBanner \/>(?:\{\/\*[^*\n]*\*\/\})?\{thread\?\.id \? <GroupSharedContext threadId=\{thread\.id\}[ />]/,
  };
  type Mount = { safety: RegExp; rest: RegExp };
  const mountProblem = (text: string, mount: Mount): string | null => {
    const place = stripPlace(text);
    if (!place) return "the rail is not in <StripPlace>";
    if (!mount.safety.test(place.safety)) return `\`safety\` is not the safety bar of this thread alone: ${place.safety}`;
    return mount.rest.test(place.rest) ? null : `the mount's condition is not the thread id alone: ${place.rest}`;
  };
  const SCREENS: Array<[string, Mount, string, RegExp]> = [
    ["travel-buddy-standalone/app/messages/[id].tsx", DIRECT, "SharedContextRail", RAIL_IMPORT],
    ["travel-buddy-standalone/src/components/GroupChatScreen.tsx", GROUP, "GroupSharedContext", GROUP_IMPORT],
  ];
  /** The place of the rail follows the header of the page, and the message list follows it: nothing opens or closes between them. */
  const onPage = (code: string, header: string, opens: string, closes: string): boolean => {
    const page = stripComments(code), from = page.indexOf(opens), to = page.indexOf(closes, from);
    return from > 0 && to > from && page.split(opens).length === 2
      && page.slice(0, from).replace(/(?:\{\s*\}|\s)+$/, "").endsWith(`\n  return (\n    <KeyboardSafeScrollView style={styles.screen}>\n      ${header}`)
      && /^\s*<View style=\{styles\.listPlace\}>/.test(page.slice(to + closes.length));
  };
  const PAGES: Array<[string, string, string, string]> = [
    ["app/messages/[id].tsx", "{threadHeader()}", "{id ? <CoordinationPanel ", " : strips(null, null, null)}"],
    ["src/components/GroupChatScreen.tsx", "{Header}", "<StripPlace urgent={safetyQuiet} ", "</StripPlace>"],
  ];
  const liveLines = (rel: string) => readFileSync(resolve(REPO, rel), "utf8").split("\n").map((l, i) => [i + 1, l] as const).filter(([, l]) => !/^\s*(\/\/|\*|\{\/\*)/.test(l));
  for (const [rel, mount, component, imported] of SCREENS) {
    it(`${rel} mounts <${component}> beside the message list, conditional only on the thread id`, () => {
      const live = liveLines(rel);
      assert.ok(live.some(([, l]) => imported.test(l)),
        "the rail is not imported from the Telegraph feature");
      const mounts = live.filter(([, l]) => l.includes(`<${component}`));
      assert.equal(mounts.length, 1, `expected exactly one mount: ${JSON.stringify(mounts)}`);
      const [lineNo, text] = mounts[0]!;
      assert.equal(mountProblem(text, mount), null, `line ${lineNo}`);
      const indent = stripPlace(text)!.indent;
      const list = live.find(([n, l]) => n > lineNo && /^\s*(?:<View style=\{styles\.listPlace\}>)?<FlatList\b/.test(l));
      assert.ok(list, "no message list after the rail");
      assert.equal(/^(\s*)/.exec(list[1])![1], indent, `line ${lineNo}: the rail is not at the message list's depth (line ${list[0]})`);
      const end = live.find(([n, l]) => n > lineNo && l.includes("</StripPlace>"));
      assert.ok(end && end[0] < list[0] && end[1] === `${indent}</StripPlace>`, "the place of the rail does not end before the message list");
    });
  }

  it("COUNTER-CHECK: a condition, a wrapper or another slot before the rail is seen, also behind a `: null}` of its own", () => {
    for (const [rel, mount, component] of SCREENS) {
      const text = liveLines(rel).find(([, l]) => l.includes(`<${component}`))![1];
      const banner = "><TelegraphConnectionBanner />";
      assert.equal(text.split(banner).length, 2, rel);
      for (const [name, changed] of Object.entries({
        "a flag around the rail": text.replace(banner, `>{railOn ? <Fold look={wide ? 1 : null}${banner}`),
        "a wrapper after the safety bar": text.replace(banner, `><Fold open={open ? 1 : null}${banner}`),
        "another slot": text.replace(banner, `${banner}{railGate}`),
        "another condition": text.replace(/\{(id|thread\?\.id) \? <(SharedContextRail|GroupSharedContext)/, "{$1 && railOn ? <$2"),
        "no safety bar": text.replace("<SafetyModeBar ", "<QuietBar "),
      })) {
        assert.notEqual(changed, text, `${rel}: the counter-example no longer applies: ${name}`);
        assert.notEqual(mountProblem(changed, mount), null, `${rel}: ${name}`);
      }
    }
  });

  it("both screens draw it between the header and the message list, inside nothing else", () => {
    for (const [rel, ...page] of PAGES) assert.equal(onPage(read(rel), ...page), true, rel);
  });

  it("COUNTER-CHECK: a condition or a wrapper opened on an earlier line is seen", () => {
    for (const [rel, header, opens, closes] of PAGES) {
      const code = read(rel);
      for (const [name, before, after] of [["a flag", "{railOn && (\n      ", "\n      )}"], ["a wrapper", "<Fold open={railOn}>\n      ", "\n      </Fold>"]] as const) {
        const start = code.indexOf(opens), end = code.indexOf(closes, start) + closes.length;
        const changed = code.slice(0, start) + before + code.slice(start, end) + after + code.slice(end);
        assert.equal(onPage(changed, header, opens, closes), false, `${rel}: ${name}`);
      }
    }
  });

  it("StripPlace draws its children with no condition of its own", () => {
    const src = read("src/features/telegraph/ui/StripPlace.tsx");
    // The whole body, so that an early return or a condition in front of the children changes the text and fails here.
    assert.match(src, /\nexport function StripPlace\(\{ urgent, safety, children \}: \{ urgent\?: boolean; safety\?: React\.ReactNode; children: React\.ReactNode \}\) \{\n {2}const short = useWindowDimensions\(\)\.height < 700;\n {2}return \(\n {4}<View style=\{\{[^\n]*\}\}>\n {6}\{safety \? <Part first testID="telegraph-safety-place">\{safety\}<\/Part> : null\}\n {6}<Part testID="telegraph-strips">\{children\}<\/Part>\n {4}<\/View>\n {2}\);\n\}\n/);
    const part = /\nfunction Part\(\{ first, testID, children \}: [^\n]*\) \{\n([\s\S]*?)\n\}\n/.exec(src)?.[1] ?? "";
    assert.deepEqual(componentReturns(part), ["return ("], "Part has another way out");
    assert.equal((part.match(/\bchildren\b/g) ?? []).length, 1, "Part asks something of its children before it draws them");
    assert.match(part, /\n {2}return \(\n {4}<View style=\{[^\n]*\}>\n {6}<ScrollView [^\n]*testID=\{testID\}[^\n]*\n(?: {8}on[^\n]*\n)*? {8}onScroll=[^\n]*\}>\n {8}\{children\}\n {6}<\/ScrollView>\n/);
  });

  /** The first words of every `return` that ends the component itself: in its body or in an `if` there, and not in a function inside it. */
  function componentReturns(body: string): string[] {
    const out: string[] = [];
    const inside: boolean[] = [];
    for (let i = 0; i < body.length; i++) {
      if (body[i] === "{") inside.push(/(?:\bif \((?:[^{}]|\n)*\)|\belse)\s*$/.test(body.slice(body.lastIndexOf("\n", i) + 1, i)));
      else if (body[i] === "}") inside.pop();
      else if (inside.every(Boolean) && /^return\b/.test(body.slice(i, i + 7)) && !/[\w$.]/.test(body[i - 1] ?? " ")) out.push(/^return ?[\w.]*\(?/.exec(body.slice(i))![0]);
    }
    return out;
  }

  it("the direct chat hands its strips to CoordinationPanel, or draws them itself, and the panel draws them in every case", () => {
    const rel = "travel-buddy-standalone/app/messages/[id].tsx";
    const live = liveLines(rel);
    const rail = live.find(([, l]) => l.includes("<SharedContextRail"))!, indent = stripPlace(rail[1])!.indent;
    const before = live.filter(([n]) => n < rail[0]).at(-1)!;
    assert.equal(before[1], "  const strips = (outcome: React.ReactNode, ask: React.ReactNode, plan: React.ReactNode) => (", "the place of the rail is drawn by something else");
    const list = live.find(([n, l]) => n > rail[0] && /^\s*<FlatList\b/.test(l))!;
    const mounts = live.filter(([, l]) => l.includes("{strips}") || l.includes("strips("));
    assert.equal(mounts.length, 1, "the strips are drawn in another place too, or nowhere");
    assert.equal((stripComments(read("app/messages/[id].tsx")).match(/\bstrips\b/g) ?? []).length, 3, "the strips are named elsewhere too");
    assert.ok(mounts[0]![0] > rail[0] && mounts[0]![0] < list[0], "the strips are not drawn above the message list");
    assert.ok(mounts[0]![1].startsWith(`${indent}{id ? <CoordinationPanel `) && mounts[0]![1].endsWith(">{strips}</CoordinationPanel> : strips(null, null, null)}"), `the strips are drawn on a condition: ${mounts[0]![1]}`);

    const src = stripComments(read("src/features/telegraph/coordination/CoordinationPanel.tsx"));
    assert.match(src, /\nexport function CoordinationPanel\(props: CoordinationPanelProps\) \{\n {2}return <PanelWithSheets key=\{props\.threadId\} \{\.\.\.props\} \/>;\n\}\n/);
    const sheets = /\nfunction PanelWithSheets\(props: CoordinationPanelProps\) \{\n([\s\S]*?)\n\}\n/.exec(src)?.[1] ?? "";
    assert.deepEqual(componentReturns(sheets), ["return ("]);
    assert.match(sheets, /\n {2}return \(\n {4}<>\n {6}\{props\.children \? null : outcome\}\n {6}<PlanCoordination \{\.\.\.props\} outcome=\{outcome\} /);
    const plan = /\nfunction PlanCoordination\(\{[\s\S]*?\n {2}children: place, [\s\S]*?\n\}: [^\n]*\) \{\n([\s\S]*?)\n\}\n/.exec(src)?.[1] ?? "";
    assert.match(plan, /\n {2}const placed = \(plan: React\.ReactNode\) => \(place\n {4}\? place\(outcome, [^\n]*, plan\)\n {4}: plan\);\n/);
    const returns = componentReturns(plan);
    assert.ok(returns.length >= 5, `the panel's returns are not seen: ${returns.length}`);
    assert.deepEqual(returns.filter((r) => r !== "return placed("), [], "the panel has a way out that does not draw the strips");
    // CONTROL: such a way out is seen, in the body and in an `if` with a block; one in a function inside is none.
    assert.deepEqual(componentReturns("  if (!data) return null;\n  return placed(x);"), ["return null", "return placed("]);
    assert.deepEqual(componentReturns("  if (writing) {\n    return null;\n  }\n  const f = () => {\n    return 1;\n  };\n  return placed(x);"), ["return null", "return placed("]);
  });

  it("GroupSharedContext renders the rail for its thread with no condition of its own", () => {
    const src = read("src/features/telegraph/sharedContext/ConversationContext.tsx");
    assert.match(src, /^import \{ SharedContextRail \} from '\.\/SharedContextRail\.tsx';$/m);
    // Both bodies are matched whole: an early return, a flag or a wrapper in
    // front of the rail changes the text and fails here. So does a condition in
    // the row under it, which says in one word what the folded rail holds: it is
    // left out only where there is neither a way to the trip nor such a word.
    const PROPS = String.raw`\{ threadId, lead, scrolled \}: \{ threadId: string; (?:\/\*\*[^*\n]*\*\/ )?lead\?: React\.ReactNode; (?:\/\*\*[^*\n]*\*\/ )?scrolled\?: boolean \}`;
    assert.match(src, new RegExp(String.raw`\nexport function GroupSharedContext\(${PROPS}\) \{\n  const \{ userId, sessionRevision \} = useSession\(\);\n  return <GroupContextContent key=\{[^\n]*\} threadId=\{threadId\} lead=\{lead\} scrolled=\{scrolled\} \/>;\n\}`));
    assert.match(src, new RegExp(String.raw`\nfunction GroupContextContent\(${PROPS}\) \{\n  const \[expanded, setExpanded\] = useState\(false\);\n  const open = useOpenSharedObject\(threadId\);\n  return <SharedContextRail threadId=\{threadId\} scrolled=\{scrolled\} onOpenObject=\{open\} onSeeAll=\{\(\) => setExpanded\(true\)\} row=\{\(summary\) => expanded\n    \? <ConversationContext threadId=\{threadId\} expanded onExpanded=\{setExpanded\} lead=\{lead\}\n      actions=\{\{\}\} onOpenObject=\{open\} \/>\n    : lead \|\| summary \? <ContextRow lead=\{lead\}>\{summary \? <StripChip [^\n]* label=\{summary\} onPress=\{\(\) => setExpanded\(true\)\} \/> : null\}<\/ContextRow> : null\} \/>;\n\}\n`));
  });
});
