'use strict';
const { fs, path, toPosix, splitName, PLATFORMS, PLATFORM_EXT } = require('./common.cjs');

/**
 * Walk the source roots and put every file in exactly one category, so the
 * report can reconcile what was read with what was set aside.
 */
function scan(root, config) {
  const files = [];
  const walk = (dir) => {
    let entries;
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    entries.sort((a, b) => (a.name < b.name ? -1 : 1));
    for (const e of entries) {
      const full = path.join(dir, e.name);
      if (e.isDirectory()) { if (e.name !== 'node_modules' && e.name !== '.git') walk(full); } else if (e.isFile()) files.push(full);
    }
  };
  for (const r of config.sourceRoots) walk(path.join(root, r));
  return files.map((full) => {
    const rel = toPosix(path.relative(root, full));
    const nm = splitName(rel);
    const category = categorize(rel, nm, config);
    const platforms = nm && nm.platform ? PLATFORM_EXT[nm.platform] : PLATFORMS;
    return { full, rel, category, platforms, platformVariant: !!(nm && nm.platform), shipped: ['screen', 'layout', 'client', 'special'].includes(category) };
  });
}

function categorize(rel, nm, config) {
  if (!nm) return 'non-code';
  if (/\.d\.tsx?$/.test(rel)) return 'declaration';
  if (/(^|\/)__tests__\//.test(rel) || /\.(test|spec)\.[cm]?[jt]sx?$/.test(rel)) return 'test';
  if (config.supportDirs.some((d) => rel.split('/').includes(d))) return 'test-support';
  const inApp = rel.startsWith(`${config.appDir}/`);
  const leaf = nm.base.split('/').pop();
  if (inApp && leaf === '_layout') return 'layout';
  if (inApp && leaf.startsWith('+')) return 'special';
  if (inApp) return 'screen';
  return 'client';
}

module.exports = { scan };
