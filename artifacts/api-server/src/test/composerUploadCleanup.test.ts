import { OBJECT_MISSING } from './helpers/storageAddress.js';
import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';
import { cleanupCancelledComposerUploads, _resetCancelledUploadCleanupPosition } from '../services/media/CancelledComposerUploadCleanup.js';
import { eraseAccountComposerUploads } from '../services/accountDeletion/composerUploads.js';
import { cleanComposerUpload } from '../routes/composerUploads.js';
import { provesObjectMissing, removeObjects } from '../lib/media/objectRemoval.js';
type Row = Record<string, any>;
beforeEach(() => _resetCancelledUploadCleanupPosition());
function fixture(rows: Row[]) {
    const tables: Record<string, Row[]> = { composer_upload_intents: rows, posts: [] };
    const removals: string[][] = [];
    const reads = { count: 0, failAt: 0 };
    let failStorage = false;
    const client: any = {
        storage: { from: () => ({ remove: async (paths: string[]) => {
                    if (failStorage)
                        throw new Error('Storage unavailable');
                    removals.push(paths);
                    return { data: paths.map(name => ({ name })), error: null };
                } }) },
        from(table: string) {
            const filters: Array<(row: Row) => boolean> = [];
            const order: string[] = [];
            let operation = 'read', patch: Row = {}, single = false, most = Infinity;
            const b: any = {
                select: () => b, order: (key: string) => { order.push(key); return b; }, limit: (count: number) => { most = count; return b; },
                or(filter: string) {
                    // The one filter that maintenance sends: rows after (updated_at, id). Anything else fails here.
                    const after = /^updated_at\.gt\."([^"]+)",and\(updated_at\.eq\."([^"]+)",id\.gt\."([^"]+)"\)$/.exec(filter);
                    assert.ok(after, filter);
                    filters.push(row => row.updated_at > after[1]! || (row.updated_at === after[2] && row.id > after[3]!));
                    return b;
                },
                eq: (key: string, value: unknown) => { filters.push(row => row[key] === value); return b; },
                lt: (key: string, value: string) => { filters.push(row => row[key] < value); return b; },
                update: (value: Row) => { operation = 'update'; patch = value; return b; },
                delete: () => { operation = 'delete'; return b; },
                maybeSingle: () => { single = true; return b; },
                then(resolve: (result: unknown) => unknown, reject: (error: unknown) => unknown) {
                    let matches = (tables[table] ?? []).filter(row => filters.every(filter => filter(row)));
                    if (operation === 'read' && table === 'composer_upload_intents' && !single) {
                        reads.count++;
                        if (reads.count === reads.failAt) return Promise.resolve({ data: null, error: { code: '57014' } }).then(resolve, reject);
                        matches = matches.sort((a, c) => { for (const key of order) if (a[key] !== c[key]) return a[key] < c[key] ? -1 : 1; return 0; }).slice(0, most);
                    }
                    if (operation === 'update')
                        matches.forEach(row => Object.assign(row, patch));
                    if (operation === 'delete')
                        tables[table] = tables[table]!.filter(row => !matches.includes(row));
                    return Promise.resolve({ data: single ? matches[0] ?? null : matches, error: null }).then(resolve, reject);
                },
            };
            return b;
        },
    };
    return { client, tables, removals, reads, fail: (value: boolean) => { failStorage = value; } };
}
const row = (state = 'cancelled', id = 'operation', owner = 'owner') => ({ id, owner_id: owner, state, storage_paths: [`${owner}/composer-drafts/${id}.jpg`], updated_at: '2026-01-01', cleanup_pending: true });
test('maintenance deletes only expired cancelled intents, survives failure, and acknowledges once', async () => {
    const f = fixture([row(), row('ready', 'saved'), row('published', 'committed'), { ...row('cancelled', 'recent'), updated_at: '2026-12-01' }]);
    f.fail(true);
    assert.deepEqual(await cleanupCancelledComposerUploads(f.client, '2026-06-01', 200), { cleaned: 0, errors: 1 });
    assert.equal(f.tables.composer_upload_intents![0]!.cleanup_pending, true);
    f.fail(false);
    assert.deepEqual(await cleanupCancelledComposerUploads(f.client, '2026-06-01', 200), { cleaned: 1, errors: 0 });
    assert.deepEqual(await cleanupCancelledComposerUploads(f.client, '2026-06-01', 200), { cleaned: 0, errors: 0 });
    assert.deepEqual(f.removals, [['owner/composer-drafts/operation.jpg']]);
});
test('cleanup refuses foreign paths and committed bytes; missing-row late writes clean only server-known owned paths', async () => {
    const f = fixture([{ ...row(), storage_paths: ['other/private.jpg'] }, row('published', 'committed')]);
    assert.equal(await cleanComposerUpload(f.client, 'owner', 'operation'), false);
    assert.equal(await cleanComposerUpload(f.client, 'owner', 'committed'), false);
    assert.equal(await cleanComposerUpload(f.client, 'owner', 'missing', ['other/private.jpg']), false);
    assert.equal(await cleanComposerUpload(f.client, 'owner', 'missing', ['owner/composer-drafts/missing.jpg']), true);
    assert.deepEqual(f.removals, [['owner/composer-drafts/missing.jpg']]);
});
test('account erasure retains operational records on byte failure, then deletes only that account', async () => {
    const f = fixture([row('published'), row('ready', 'saved'), row('ready', 'foreign', 'other')]);
    f.fail(true);
    await assert.rejects(eraseAccountComposerUploads(f.client, 'owner'));
    assert.equal(f.tables.composer_upload_intents!.length, 3);
    assert.equal(f.tables.composer_upload_intents![0]!.state, 'cancelled');
    f.fail(false);
    assert.equal(await eraseAccountComposerUploads(f.client, 'owner'), 2);
    assert.deepEqual(f.tables.composer_upload_intents!.map(value => value.owner_id), ['other']);
    assert.equal(await eraseAccountComposerUploads(f.client, 'owner'), 0);
});

/** Storage that removes only `removes`, and answers a question about a file by `states`. */
function passesOver(removes: (name: string) => boolean, states: (name: string) => object, refuse: (sent: string[]) => unknown = () => null, shown: (id: string) => unknown = id => ({ data: { id, public: false }, error: null })) {
    const asked: string[] = [], sent: string[][] = [];
    const bucket = {
        remove: async (paths: string[]) => { sent.push(paths); const error = refuse(paths); return error ? { data: null, error } : { data: paths.filter(removes).map(name => ({ name })), error: null }; },
        info: async (name: string) => { asked.push(name); return states(name); },
    };
    const looks: string[] = [];
    return { client: { storage: { getBucket: async (id: string) => { looks.push(id); return shown(id); }, from: () => bucket } } as any, asked, sent, looks };
}
const MISSING = { data: null, error: OBJECT_MISSING };
test('only a file that Storage names, or says is missing, counts as gone', async () => {
    const states: Record<string, object> = { there: { data: { id: 'x' }, error: null }, missing: MISSING, proxy: { data: null, error: { status: 404 } }, http404: { data: null, error: { status: 404, statusCode: '404', message: 'Object not found' } }, bucket: { data: null, error: { ...OBJECT_MISSING, message: 'Bucket not found' } }, reworded: { data: null, error: { ...OBJECT_MISSING, message: 'not found' } }, denied: { data: null, error: { status: 403, statusCode: 'AccessDenied' } } };
    const storage = passesOver(name => name === 'removed', name => { if (name === 'silent') throw new Error('timeout'); return states[name]!; });
    assert.deepEqual(await removeObjects(storage.client, 'post-media', ['removed', ...Object.keys(states), 'silent']), { removed: 1, inDoubt: ['there', 'proxy', 'http404', 'bucket', 'reworded', 'denied', 'silent'], refused: null });
    assert.ok(!storage.asked.includes('removed'), 'what was named needs no question');
    for (const answer of [null, undefined, {}, [null], ['removed']]) {
        const odd = { storage: { from: () => ({ remove: async () => ({ data: answer, error: null }), info: async () => ({ data: { id: 'x' }, error: null }) }) } } as any;
        assert.deepEqual(await removeObjects(odd, 'post-media', ['removed']), { removed: 0, inDoubt: ['removed'], refused: null }, JSON.stringify(answer));
    }
});
test('a file counts as missing only to a client that is shown the bucket', async () => {
    // Storage tells a client that may not see a private file the same as one that asks for a file that is not there.
    const other = { data: { id: 'another-bucket' }, error: null }, hidden = { data: null, error: { ...OBJECT_MISSING, message: 'Bucket not found' } };
    for (const [answer, gone] of [[undefined, true], [hidden, false], [other, false], [{ data: null, error: null }, false], [{ data: { id: 'post-media' }, error: { status: 503 } }, false], ['throws', false]] as Array<[any, boolean]>) {
        const storage = passesOver(() => false, () => MISSING, undefined, answer === undefined ? undefined : () => { if (answer === 'throws') throw new Error('timeout'); return answer; });
        const { inDoubt } = await removeObjects(storage.client, 'post-media', ['a', 'b', 'c']);
        assert.deepEqual([inDoubt, storage.looks], [gone ? [] : ['a', 'b', 'c'], ['post-media']], JSON.stringify(answer));
    }
    const present = passesOver(() => false, () => ({ data: { id: 'x' }, error: null })); await removeObjects(present.client, 'post-media', ['a']); assert.deepEqual(present.looks, [], 'nobody claims that it is missing');
    const real = { status: 400, statusCode: '404', message: 'Object not found' }, sees = (id: unknown) => ({ storage: { getBucket: async () => ({ data: id ? { id } : null, error: id ? null : real }) } });
    assert.deepEqual([await provesObjectMissing(sees('post-media'), 'post-media', real), await provesObjectMissing(sees(null), 'post-media', real), await provesObjectMissing(sees('post-media'), 'post-media', { status: 503 })], [true, false, false]);
});
test('every name is tried after a refusal, and an outage is not asked about file by file', async () => {
    const names = Array.from({ length: 250 }, (_, index) => `f${index}`), first = { message: 'first' };
    const storage = passesOver(() => true, () => MISSING, sent => sent.includes('f0') ? first : sent.includes('f100') ? { message: 'second' } : null);
    assert.deepEqual(await removeObjects(storage.client, 'post-media', names), { removed: 50, inDoubt: [], refused: first });
    assert.deepEqual(storage.sent.map(list => list.length), [100, 100, 50]);
    const down = passesOver(() => false, () => ({ data: null, error: { status: 503 } }));
    assert.deepEqual((await removeObjects(down.client, 'post-media', names)).inDoubt, names); assert.equal(down.asked.length, 30);
});
test('account erasure keeps the record of an upload whose file may still be there', async () => {
    for (const [state, erased] of [[{ data: { id: 'x' }, error: null }, false], [{ data: null, error: { status: 503 } }, false], [MISSING, true]] as const) {
        const f = fixture([row('ready')]); f.client.storage = passesOver(() => false, () => state).client.storage;
        const run = eraseAccountComposerUploads(f.client, 'owner');
        if (erased) assert.equal(await run, 1); else await assert.rejects(run);
        assert.equal(f.tables.composer_upload_intents!.length, erased ? 0 : 1);
    }
    const f = fixture([row('ready')]); f.client.storage = passesOver(() => true, () => MISSING, () => ({ message: 'denied' })).client.storage;
    await assert.rejects(eraseAccountComposerUploads(f.client, 'owner')); // a refusal is no answer, even if the file is missing
    assert.equal(f.tables.composer_upload_intents!.length, 1);
});

test('cancel and maintenance keep a partially removed draft pending until each object is confirmed gone', async () => {
    const paths = ['owner/composer-drafts/a.jpg', 'owner/composer-drafts/b.jpg'];
    const intent = { ...row(), storage_paths: paths };
    const f = fixture([intent]);
    for (const state of [{ data: { id: 'b' }, error: null }, { data: null, error: { status: 503 } }]) {
        f.client.storage = passesOver(name => name === paths[0], () => state).client.storage;
        assert.equal(await cleanComposerUpload(f.client, 'owner', 'operation'), false);
        assert.equal(await cleanComposerUpload(f.client, 'owner', 'late', paths), false);
        assert.deepEqual(await cleanupCancelledComposerUploads(f.client, '2026-06-01', 200), { cleaned: 0, errors: 1 });
        assert.equal(intent.cleanup_pending, true);
    }
    f.client.storage = passesOver(() => false, () => MISSING).client.storage;
    assert.equal(await cleanComposerUpload(f.client, 'owner', 'operation'), true);
    assert.equal(intent.cleanup_pending, true, 'a late write can still arrive before expiry');
    assert.deepEqual(await cleanupCancelledComposerUploads(f.client, '2026-06-01', 200), { cleaned: 1, errors: 0 });
    assert.equal(intent.cleanup_pending, false);
});

test('maintenance cannot clear a cleanup request renewed while storage was answering', async () => {
    const intent = row();
    const f = fixture([intent]);
    f.client.storage = passesOver(() => { intent.updated_at = '2026-08-01'; return true; }, () => MISSING).client.storage;
    const result = await cleanupCancelledComposerUploads(f.client, '2026-06-01', 200);
    assert.equal(intent.cleanup_pending, true);
    assert.equal(result.cleaned, 0);
});

for (const [why, keep] of [
    ['with a path of somebody else', { storage_paths: ['other/private.jpg'] }],
    ['whose file Storage does not remove', { storage_paths: ['owner/composer-drafts/stuck.jpg'] }],
] as const) {
    test(`maintenance reads on past a cancelled draft ${why}`, async () => {
        // The same instant: only the id tells the first two apart.
        const f = fixture([row('cancelled', 'c'), { ...row('cancelled', 'a'), ...keep }, row('cancelled', 'b')]);
        const storage = passesOver(name => !name.endsWith('stuck.jpg'), () => ({ data: { id: 'x' }, error: null }));
        f.client.storage = storage.client.storage;
        assert.deepEqual(await cleanupCancelledComposerUploads(f.client, '2026-06-01', 1), { cleaned: 1, errors: 1 });
        const pending = () => f.tables.composer_upload_intents!.filter(value => value.cleanup_pending).map(value => value.id).sort();
        assert.deepEqual(pending(), ['a', 'c'], 'one row a pass, and the kept one does not take the place');
        _resetCancelledUploadCleanupPosition(); // a pass that begins with the oldest again, as after a restart
        assert.deepEqual(await cleanupCancelledComposerUploads(f.client, '2026-06-01', 1), { cleaned: 1, errors: 1 });
        assert.deepEqual(pending(), ['a']);
    });
}

test('maintenance cleans no more than its limit, stops when its time is up, and counts a page it could not read', async () => {
    const kept = { ...row('cancelled', 'a'), storage_paths: ['other/private.jpg'] };
    const draft = (id: string) => row('cancelled', id);
    const full = fixture([kept, draft('b'), draft('c'), draft('d')]);
    assert.deepEqual(await cleanupCancelledComposerUploads(full.client, '2026-06-01', 2), { cleaned: 2, errors: 1 });
    assert.equal(full.tables.composer_upload_intents![3]!.cleanup_pending, true);
    _resetCancelledUploadCleanupPosition(); // each fixture is a database of its own
    const late = fixture([kept, draft('b')]);
    assert.deepEqual(await cleanupCancelledComposerUploads(late.client, '2026-06-01', 1, 0), { cleaned: 0, errors: 1 });
    assert.equal(late.reads.count, 1);
    _resetCancelledUploadCleanupPosition();
    const broken = fixture([kept, draft('b')]);
    broken.reads.failAt = 2;
    assert.deepEqual(await cleanupCancelledComposerUploads(broken.client, '2026-06-01', 1), { cleaned: 0, errors: 2 });
});

/** Cancelled drafts with these ids, the oldest first; the files of `stuck` are never removed. */
function drafts(ids: string[], stuck: Set<string>) {
    const f = fixture(ids.map((id, n) => ({ ...row('cancelled', id), updated_at: `2026-01-0${n + 1}` })));
    const storage = passesOver(name => ![...stuck].some(id => name.endsWith(`/${id}.jpg`)), () => ({ data: { id: 'x' }, error: null }));
    f.client.storage = storage.client.storage;
    return {
        ...f, sent: storage.sent,
        pass: (limit = 1, budgetMs = 0) => cleanupCancelledComposerUploads(f.client, '2026-06-01', limit, budgetMs),
        pending: () => f.tables.composer_upload_intents!.filter(value => value.cleanup_pending).map(value => value.id),
    };
}

test('slow drafts that are kept do not hold up newer ones: the next pass goes on where this one ran out of time', async () => {
    const stuck = new Set(['a']), f = drafts(['a', 'b', 'c'], stuck);
    for (let n = 0; n < 3; n++) await f.pass();
    assert.deepEqual(f.pending(), ['a'], 'the newer drafts were never reached');
    assert.ok(f.sent.flat().includes('owner/composer-drafts/b.jpg') && f.sent.flat().includes('owner/composer-drafts/c.jpg'));
    stuck.clear();
    assert.deepEqual(await f.pass(), { cleaned: 1, errors: 0 }, 'after the end the oldest has its turn again');
    assert.deepEqual(f.pending(), []);
});

test('a pass that began in the middle returns to the oldest, looks at each draft once, and leaves nothing to remember', async () => {
    const stuck = new Set(['a', 'b', 'c']), f = drafts(['a', 'b', 'c'], stuck);
    assert.deepEqual(await f.pass(), { cleaned: 0, errors: 1 });
    for (const limit of [1, 2, 200]) assert.deepEqual(await f.pass(limit, 60_000), { cleaned: 0, errors: 3 }, `limit ${limit}`);
    stuck.clear();
    await f.pass();
    assert.deepEqual(f.pending(), ['b', 'c'], 'after a complete pass the next one begins with the oldest');
});

test('a position past every draft does not cost a pass: it starts with the oldest at once', async () => {
    const stuck = new Set(['a', 'b', 'c']), f = drafts(['a', 'b', 'c'], stuck);
    for (let n = 0; n < 3; n++) await f.pass();
    stuck.clear();
    assert.deepEqual(await f.pass(), { cleaned: 1, errors: 0 });
    assert.deepEqual(f.pending(), ['b', 'c']);
});

test('a page that cannot be read does not lose the position', async () => {
    const f = drafts(['a', 'b', 'c'], new Set(['a']));
    await f.pass();
    f.reads.failAt = 2;
    assert.deepEqual(await f.pass(), { cleaned: 0, errors: 1 });
    assert.deepEqual(await f.pass(), { cleaned: 1, errors: 0 });
    assert.deepEqual(f.pending(), ['a', 'c']);
});

test('the remembered position is only where to start: a draft another server cleaned meanwhile is left alone', async () => {
    const f = drafts(['a', 'b', 'c'], new Set(['a']));
    await f.pass();
    f.tables.composer_upload_intents![0]!.cleanup_pending = false; // the draft it stopped at
    f.tables.composer_upload_intents![1]!.cleanup_pending = false;
    assert.deepEqual(await f.pass(), { cleaned: 1, errors: 0 });
    assert.deepEqual(f.pending(), []);
    assert.ok(!f.sent.flat().includes('owner/composer-drafts/b.jpg'));
});
