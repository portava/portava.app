"""Add the lock prerequisite to a local, unminified iOS test export only."""
from pathlib import Path
import sys

ADAPTER = 'cacheDirectory: mod.cacheDirectory,'
BATCH = '// 1. Stage, sequentially.'
SINGLE = 'yield stagePart(fs, part, partUri);'
DOWNLOAD = """
          qaControlDownload: (url, dest) => mod.downloadAsync(url, dest, {sessionType: mod.FileSystemSessionType.BACKGROUND}),"""

# A failed batch is eligible for a single PUT in the normal transport. During
# this test the same prerequisite must cover that fallback as well.
CHECK = """if (typeof owner !== 'string' || !owner.length) throw new Error('Missing test slot');
        if (_putPartsInBackground.qaControlOwner !== owner) {
          var fixtureControl = dir + 'rumazi-firstpart-control.bin';
          try {
            var firstPartURL = parts[0].url;
            var storagePrefix = firstPartURL.indexOf('/storage/v1/object/upload/sign/');
            if (storagePrefix < 10) throw new Error('Missing test Storage URL');
            var controlURL = firstPartURL.slice(0, storagePrefix) + '/check-first-part';
            var response = yield fs.qaControlDownload(controlURL, fixtureControl);
            if (!response || response.status !== 200) throw new Error('First part timing prerequisite failed');
          } finally {
            yield fs.deleteAsync(fixtureControl, {idempotent:true}).catch(() => {});
          }
          _putPartsInBackground.qaControlOwner = owner;
        }
        """
GUARD = """if (!owner || _putPartsInBackground.qaControlOwner !== owner) {
              throw new Error('No single PUT before the lock prerequisite');
            }
            """


def patch(text):
    anchors = (ADAPTER, BATCH, SINGLE, 'function _putPartsInBackground()',
               'yield stagePart(fs, p.part, _uri);')
    if any(text.count(a) != 1 for a in anchors) or 'qaControlDownload' in text:
        raise ValueError('Expected a clean unminified iOS Metro export')
    if not text.index(anchors[3]) < text.index(BATCH) < text.index(anchors[4]):
        raise ValueError('Unexpected staging order')
    edited = text.replace(ADAPTER, ADAPTER + DOWNLOAD).replace(BATCH, CHECK + BATCH).replace(SINGLE, GUARD + SINGLE)
    if edited.replace(DOWNLOAD, '').replace(CHECK, '').replace(GUARD, '') != text:
        raise ValueError('Unexpected changes outside the test prerequisite')
    return edited


if __name__ == '__main__':
    source, dest = map(Path, sys.argv[1:])
    if source.resolve() == dest.resolve() or dest.exists():
        raise ValueError('Write to a new test-only path')
    dest.write_text(patch(source.read_text()))
