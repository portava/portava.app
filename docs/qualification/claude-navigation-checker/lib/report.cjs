'use strict';
const { RULES } = require('./classify.cjs');

function toJson(r, meta) {
  const sites = r.sites.map((s) => ({
    id: s.id, file: s.file, line: s.line, action: s.action, expression: s.expr, status: s.status, why: s.why || undefined, toolStatus: s.toolStatus !== s.status ? s.toolStatus : undefined, reviews: s.reviews, platforms: s.platforms,
    helper: s.helper, checksHistory: s.checksHistory, note: s.note, usedByScreens: s.usedBy.screens.slice(0, 8), usedByScreenCount: s.usedBy.screens.length, alwaysMounted: s.usedBy.global || undefined,
    targets: (s.targets || []).map((t) => ({ to: t.text, status: t.status, screen: t.screen, screenFile: t.screenFile, requiredParams: t.requiredParams, at: t.at ? `${t.at.file}:${t.at.line}` : undefined, reason: t.reason, hiddenTab: t.hiddenTab, gate: t.gate, rivals: t.rivals, candidates: t.candidates, note: t.note, excluded: t.excludedReason, issues: (t.issues || []).filter((i) => i.rule !== 'RT').map((i) => ({ rule: i.rule, name: i.name, level: i.level, detail: i.detail, near: i.near, dismissedBy: i.dismissedBy })) })),
  }));
  const rep = r.review.applied; const screenFindings = rep.filter((x) => !x.siteIds.length && ['confirmed', 'suspected'].includes(x.verdict));
  const toolConfirmed = sites.filter((s) => s.status === 'confirmed' && !(s.reviews && rep.some((x) => s.reviews.includes(x.id) && x.verdict === 'confirmed')));
  return {
    tool: 'nav-check', ...meta, reconciliation: r.reconciliation,
    confirmedCount: toolConfirmed.length + rep.filter((x) => x.verdict === 'confirmed').length + r.cycles.length,
    confirmed: { reviewed: rep.filter((x) => x.verdict === 'confirmed'), unreviewedSites: toolConfirmed.map((s) => s.id), redirectCycles: r.cycles.map((c) => ({ path: c.path, edges: c.edges.map((e) => `${e.file}:${e.line}`) })) },
    suspected: { reviewed: rep.filter((x) => x.verdict === 'suspected'), unreviewedSites: sites.filter((s) => s.status === 'suspected' && !(s.reviews && rep.some((x) => s.reviews.includes(x.id) && x.verdict === 'suspected'))).map((s) => s.id) },
    dismissed: rep.filter((x) => x.verdict === 'dismissed').map((x) => ({ id: x.id, title: x.title, reason: x.reason, siteIds: x.siteIds })), staleReviews: r.review.stale, screenFindings: screenFindings.map((x) => x.id),
    registry: r.registry, deepLinks: r.deepLinks.filter((d) => !d.ok), deepLinkCount: r.deepLinks.length, layoutScreens: { total: r.layoutCheck.length, missing: r.layoutCheck.filter((l) => !l.ok) }, hiddenTabs: r.hidden,
    helpers: r.helpers, inboundLinkListeners: r.inbound, historyQueries: r.historyQueries,
    graph: { reachedScreens: r.graph.reached, unreached: r.graph.unreached, conditionalRedirectLoops: r.graph.conditionalCycles.map((c) => c.map((e) => `${e.from} -> ${e.to} (${e.file}:${e.line})`)), automaticRedirects: r.graph.autoRedirects.map((e) => ({ from: e.from, to: e.to, unconditional: e.unconditional, at: `${e.file}:${e.line}` })) },
    leads: { reviewed: rep.filter((x) => x.verdict === 'lead'), coldStartBack: r.coldBack, selfPushes: r.selfPush },
    untracedRouteText: r.sweep, parseErrors: r.parseErrors, missingFromProgram: r.missingFromProgram,
    routes: r.routes.map((x) => ({ id: x.id, url: x.pattern, files: x.siblings, platforms: x.platforms, params: r.screenParams[x.id] })), sites,
  };
}

const esc = (s) => String(s === undefined || s === null ? '' : s).replace(/\|/g, '\\|').replace(/\n/g, ' ');
const table = (head, rows) => (rows.length ? [`| ${head.join(' | ')} |`, `|${head.map(() => '---').join('|')}|`, ...rows.map((r) => `| ${r.map(esc).join(' | ')} |`)].join('\n') : '_None._');

function toMarkdown(j) {
  const c = j.reconciliation; const byId = new Map(j.sites.map((s) => [s.id, s])); const at = (s) => `${s.file}:${s.line}`;
  const bad = (s) => s.targets.flatMap((t) => t.issues.filter((i) => i.level !== 'dismissed').map((i) => `${i.rule} ${i.detail}${i.near && i.near.length ? ` (closest: ${i.near.join(', ')})` : ''}`)).join('; ');
  const full = (f) => [`### ${f.id} · ${f.title}`, '', `- Severity: ${f.severity}`, `- User action: ${f.userAction}`, `- Expected: ${f.expected}`, `- Actual: ${f.actual}`, `- Source: ${(f.locations.length ? f.locations : [...new Set(f.anchors.map((a) => `${a.file}:${a.line}`))]).join(', ')}`, `- Responsible screen: ${f.screen}`, `- Reproduction: ${f.reproduction}`, ...(f.conditions ? [`- Only when: ${f.conditions}`] : []), `- Evidence: ${f.evidence}`, ...(f.reason ? [`- Why this verdict: ${f.reason}`] : []), `- Smallest repair: ${f.repair}`, ''].join('\n');
  const reasons = {}; for (const s of j.sites) if (s.status === 'runtime-only') for (const r of (s.why || 'unknown').split(', ')) reasons[r] = (reasons[r] || 0) + 1;
  const intent = {}; for (const s of j.sites) if (s.status === 'intentional') { const k = s.action.startsWith('Linking') || s.action.includes('Browser') ? 'external URL' : s.why || 'external URL'; intent[k] = (intent[k] || 0) + 1; }
  return `${[
    '# nav-check generated report', '', `Input: \`${j.root}\` · revision: \`${j.revision || 'not given'}\` · TypeScript ${j.typescript}`, '',
    'This is a static source check. No confirmed findings would not mean that every link works on a device.', '',
    '## Totals', '', table(['Files', 'Count'], [...Object.entries(c.files.byCategory), ['total', c.files.total]]), '',
    table(['Call sites', 'Count'], [...Object.entries(c.callSites.byStatus), ['total', c.callSites.total]]), '',
    `${c.callSites.direct} direct call sites and ${c.callSites.throughHelpers} calls through ${c.callSites.helpers} navigation helpers. Files balanced: ${c.files.balanced}. Call sites balanced: ${c.callSites.balanced}.`, '',
    '## Confirmed', '', ...(j.confirmed.reviewed.length ? j.confirmed.reviewed.map(full) : ['_No reviewed confirmed findings._', '']),
    '### Proven by the checker, not yet written up', '', table(['Site', 'Source', 'Target', 'Why'], j.confirmed.unreviewedSites.map((id) => byId.get(id)).map((s) => [s.id, at(s), s.expression, bad(s)])), '',
    '### Redirect cycles', '', table(['Path', 'Where'], j.confirmed.redirectCycles.map((x) => [x.path.join(' → '), x.edges.join(', ')])), '',
    '## Suspected', '', ...(j.suspected.reviewed.length ? j.suspected.reviewed.map(full) : []), '### Raised by the checker, not settled by review', '', table(['Site', 'Source', 'Target', 'Why'], j.suspected.unreviewedSites.map((id) => byId.get(id)).map((s) => [s.id, at(s), s.expression, bad(s)])), '',
    '### Suspicions dismissed by review', '', table(['Review', 'Title', 'Why it is harmless', 'Sites'], j.dismissed.map((d) => [d.id, d.title, d.reason, d.siteIds.length])), '',
    '## Runtime-only', '', table(['Reason', 'Call sites'], Object.entries(reasons).sort((a, b) => b[1] - a[1])), '',
    table(['Source', 'Action', 'Expression', 'Reason'], j.sites.filter((s) => s.status === 'runtime-only').map((s) => [at(s), s.action, s.expression, s.why])), '',
    '## Intentional', '', table(['Kind', 'Call sites'], Object.entries(intent)), '', `Hidden tabs (by design): ${j.hiddenTabs.join(', ') || 'none'}.`, '',
    '## Excluded destinations', '', table(['Screen', 'Links that reach it'], Object.entries(j.sites.filter((s) => s.status === 'excluded').flatMap((s) => [...new Set(s.targets.map((t) => t.screen).filter(Boolean))]).reduce((m, x) => { m[x] = (m[x] || 0) + 1; return m; }, {})).sort()), '',
    '## Registry and layout', '', `Screens: ${j.registry.screenFiles} files, ${j.registry.registeredScreens} registered. Layouts: ${j.registry.layoutFiles} files, ${j.registry.registeredLayouts} registered.`, '',
    table(['Registry deepLink', 'Registered on', 'Opens', 'Line'], j.deepLinks.map((d) => [d.deepLink, d.path, d.resolvesTo || 'nothing', d.line])), '',
    '## Leads kept after reading', '', table(['Lead', 'Severity', 'What was seen', 'Suggested repair'], j.leads.reviewed.map((x) => [x.title, x.severity, x.reason, x.repair])), '',
    '## Leads: screens with no traced link from the entry screen', '', table(['Screen', 'Links seen', 'Deep link', 'Flag', 'Admin'], j.graph.unreached.map((u) => [u.screen, u.linkedOnlyFrom.join(', ') || 'none', u.registryDeepLink, u.featureFlag, u.adminOnly ? 'yes' : ''])), '',
    '## Leads: conditional redirect loops', '', ...(j.graph.conditionalRedirectLoops.length ? j.graph.conditionalRedirectLoops.map((l) => `- ${l.join(' , ')}`) : ['_None._']), '',
    '## Leads: Back with nothing behind it', '', 'A generated link can open these screens first. Their Back calls do not check for history.', '',
    table(['Screen', 'Opened by', 'Back calls without a check'], j.leads.coldStartBack.map((x) => [x.screen, x.openedBy.slice(0, 3).join(', ') + (x.openedBy.length > 3 ? ` and ${x.openedBy.length - 3} more` : ''), x.unguardedBack.join(', ')])), '',
    '## Leads: a push to the screen it starts from', '', table(['Source', 'Expression', 'Screen'], j.leads.selfPushes.map((x) => [x.at, x.expression, x.screen])), '',
    '## Leads: route-like text no call was traced to', '', 'Only text with no matching screen is listed. API paths and comments about routes are left out.', '',
    table(['Source', 'Text', 'Used as'], j.untracedRouteText.filter((x) => x.status === 'confirmed' && !x.documentation && x.role !== 'call-argument').map((x) => [`${x.file}:${x.line}`, x.text, x.name ? `${x.role} ${x.name}` : x.role])), '',
    '## Stale reviews', '', table(['Review', 'Title', 'Reason'], j.staleReviews.map((s) => [s.id, s.title, s.reason])), '',
  ].join('\n')}\n`;
}

function toConsole(j, quiet) {
  const c = j.reconciliation; const s = c.callSites.byStatus; const lines = [
    `nav-check  ${j.root}  revision ${j.revision || 'not given'}`,
    `files      ${c.files.total} read: ${Object.entries(c.files.byCategory).map(([k, v]) => `${v} ${k}`).join(', ')}`,
    `routes     ${j.registry.present ? `${j.registry.screenFiles} screens, ${j.registry.registeredScreens} registered` : `${j.routes.length} screens, no registry`}`,
    `call sites ${c.callSites.total}: ${Object.entries(s).map(([k, v]) => `${v} ${k}`).join(', ')}`,
    `confirmed defects ${j.confirmedCount} (${j.confirmed.reviewed.length} reviewed, ${j.confirmed.unreviewedSites.length} found by rule only, ${j.confirmed.redirectCycles.length} redirect cycles)`,
  ];
  if (j.staleReviews.length) lines.push(`stale reviews ${j.staleReviews.length}: ${j.staleReviews.map((x) => x.id).join(', ')}`);
  if (!quiet) {
    for (const f of j.confirmed.reviewed) lines.push(`  CONFIRMED ${f.id} [${f.severity}] ${f.title}  ${f.locations.join(', ')}`);
    for (const id of j.confirmed.unreviewedSites) { const x = j.sites.find((y) => y.id === id); const i = x.targets.flatMap((t) => t.issues).find((y) => y.level === 'confirmed'); lines.push(`  CONFIRMED ${x.file}:${x.line} ${x.action} ${x.expression}  ${i ? `${i.rule} ${i.detail}` : ''}`); }
    for (const l of j.confirmed.redirectCycles) lines.push(`  CONFIRMED NAV005 ${l.path.join(' -> ')}  ${l.edges.join(', ')}`);
  }
  return lines.join('\n');
}

module.exports = { toJson, toMarkdown, toConsole, RULES };
