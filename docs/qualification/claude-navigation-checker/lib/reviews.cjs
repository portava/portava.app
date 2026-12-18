'use strict';
const { fs, path } = require('./common.cjs');

/** `text` must be inside the call. `around` is a longer fragment that must enclose it, for calls that read alike. */
function callMatches(node, m) {
  const src = node.getSourceFile().text; const from = node.getStart(); const to = node.getEnd();
  if (m.text && !src.slice(from, to).includes(m.text)) return false;
  if (!m.around) return Boolean(m.text);
  for (let p = src.indexOf(m.around); p !== -1 && p <= from; p = src.indexOf(m.around, p + 1)) if (p + m.around.length >= to) return true;
  return false;
}

/**
 * A review records what a person (or agent) concluded after reading both ends of a link.
 * It never applies blindly: `anchors` are exact source fragments that must still be present.
 * If any anchor is gone the review is reported as stale and has no effect, so a replay on
 * another revision cannot inherit an old verdict.
 *   verdict 'confirmed'  the link is proven broken
 *   verdict 'suspected'  a real doubt that source alone cannot settle
 *   verdict 'lead'       worth a look, but no tap goes wrong; never changes a call site
 *   verdict 'dismissed'  a checker suspicion that reading the target proved harmless
 */
function applyReviews(reviews, sites, root) {
  const cache = new Map(); const read = (f) => { if (!cache.has(f)) { try { cache.set(f, fs.readFileSync(path.join(root, f), 'utf8')); } catch { cache.set(f, null); } } return cache.get(f); };
  const applied = []; const stale = []; const bySite = new Map();
  for (const r of reviews) {
    const gone = (r.anchors || []).filter((a) => { const t = read(a.file); return t === null || !t.includes(a.text); });
    if (gone.length || !(r.anchors || []).length) { stale.push({ id: r.id, title: r.title, reason: gone.length ? `source changed: ${gone.map((g) => g.file).join(', ')}` : 'review has no anchors' }); continue; }
    const matched = sites.filter((s) => (r.sites || []).some((m) => m.file === s.file && (!m.action || m.action === s.action) && callMatches(s.node, m)));
    if ((r.sites || []).length && !matched.length) { stale.push({ id: r.id, title: r.title, reason: 'no matching call site' }); continue; }
    const lineAt = (a) => read(a.file).slice(0, read(a.file).indexOf(a.text)).split('\n').length;
    applied.push({ ...r, anchors: r.anchors.map((a) => ({ ...a, line: lineAt(a) })), siteIds: matched.map((s) => s.id), locations: matched.map((s) => `${s.file}:${s.line}`) });
    if (r.verdict !== 'lead') for (const s of matched) { if (!bySite.has(s)) bySite.set(s, []); bySite.get(s).push(r); }
  }
  for (const [s, list] of bySite) {
    s.toolStatus = s.status; s.reviews = list.map((r) => r.id);
    const has = (v) => list.filter((r) => r.verdict === v);
    for (const r of has('dismissed')) for (const i of s.issues) if (i.level === 'suspected' && (!r.rules || r.rules.includes(i.rule))) { i.level = 'dismissed'; i.dismissedBy = r.id; }
    if (has('confirmed').length) s.status = 'confirmed';
    else if (has('suspected').length) { if (s.status !== 'confirmed') s.status = 'suspected'; } else if (s.status === 'suspected' && !s.issues.some((i) => i.level === 'suspected')) {
      const rest = (s.targets || []).map((t) => (t.status === 'suspected' ? 'valid' : t.status)); s.status = ['runtime-only', 'valid', 'excluded', 'intentional'].find((x) => rest.includes(x)) || 'valid';
    }
  }
  return { applied, stale };
}

module.exports = { applyReviews };
