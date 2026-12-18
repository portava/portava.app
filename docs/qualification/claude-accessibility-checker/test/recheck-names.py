#!/usr/bin/env python3
"""Second, independent look at every "no name" place in results/inventory.json.

Shares no code with the checker: plain text scanning, no TypeScript parser.
Fails if the element has a label, or any text-like component inside it.
Usage: python3 test/recheck-names.py <folder with app/ and src/> [inventory.json]
"""
import json, os, re, sys
root = sys.argv[1]
inv = json.load(open(sys.argv[2] if len(sys.argv) > 2 else 'results/inventory.json'))

def tag_end(s, i):
    """Index just past the > that closes the opening tag starting at i."""
    depth, q = 0, None
    while i < len(s):
        c = s[i]
        if q:
            if c == '\\': i += 1
            elif c == q: q = None
        elif s.startswith('//', i): i = s.index('\n', i)
        elif s.startswith('/*', i): i = s.index('*/', i) + 1
        elif c in '"\'`': q = c
        elif c == '{': depth += 1
        elif c == '}': depth -= 1
        elif c == '>' and depth == 0 and s[i - 1] != '=': return i + 1
        i += 1
    raise ValueError('tag never closes')

def element(s, line):
    start = 0
    for _ in range(line - 1): start = s.index('\n', start) + 1
    m = re.compile(r'<([A-Z][\w.]*)').search(s, start)
    name, i = m.group(1), m.start(); end = tag_end(s, m.end())
    head = s[i:end]
    if head.endswith('/>'): return name, head, ''
    depth, j = 1, end
    for t in re.compile(r'<(/?)' + re.escape(name) + r'(?=[\s>/])').finditer(s, end):
        if t.group(1): depth -= 1
        elif not s[t.start():tag_end(s, t.end())].endswith('/>'): depth += 1
        if depth == 0: j = t.start(); break
    return name, head, s[end:j]

ICON = re.compile(r'(Icon|Icons|Ionicons|Feather|MaterialCommunityIcons)$')
bad = []; n = 0; seen = {}
for f in inv['findings']:
    if f['verdict'] != 'confirmed': continue
    for t in f['targets']:
        if t['rule'] != 'unnamed' or t['status'] != 'open': continue
        s = open(os.path.join(root, t['file'])).read(); n += 1
        name, head, body = element(s, t['line'])
        # comments are not drawn
        body = re.sub(r'\{/\*.*?\*/\}', '', body, flags=re.S)
        why = []
        if re.search(r'\baccessibilityLabel\b|\baria-label\b', head): why.append('has a label')
        # {...props} on the tag, not f({ ...object }) inside a handler
        if any(head[:m.start()].rstrip()[-1] not in '(,=:?[' for m in re.finditer(r'\{\s*\.\.\.', head)): why.append('has a spread')
        if re.search(r'accessibilityLabel', body): why.append('a child has a label')
        kids = set(re.findall(r'<([A-Z][\w.]*)', body))
        if any(k.endswith('Text') for k in kids): why.append('has text')
        for k in kids: seen[k] = seen.get(k, 0) + 1
        if why: bad.append(f"{t['file']}:{t['line']} <{name}> {', '.join(why)}")
print(f'{n} places checked, {n - len(bad)} agree, {len(bad)} to look at')
for b in bad: print('  ', b)
print('Everything drawn inside them:', ', '.join(f'{k} {v}' for k, v in sorted(seen.items(), key=lambda x: -x[1])))
sys.exit(1 if bad else 0)
