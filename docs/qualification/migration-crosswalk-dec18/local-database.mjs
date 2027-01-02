import { isAbsolute } from 'node:path';
import { spawn, spawnSync } from 'node:child_process';

// The only database these scripts may use: one on this machine, named in full by LOCAL_DB_URL.
// psql takes the real address from more places than the host in the URL. "?host=", "?service=",
// a second host after a comma, and the PG* variables can each send it elsewhere. So the URL may
// hold nothing but user, 127.0.0.1, port and database, and PG* variables are removed except an absolute path to a local passfile.
export function localDatabase(env = process.env) {
  const match = /^postgres(?:ql)?:\/\/(\w+)@127\.0\.0\.1:(\d{1,5})\/(\w+)$/.exec(env.LOCAL_DB_URL ?? '');
  if (!match) throw new Error('LOCAL_DB_URL must be exactly postgresql://<user>@127.0.0.1:<port>/<database>; disposable local databases only');
  // psql needs a passfile on password-authenticated rehearsal clusters.
  // A passfile cannot change the host, port, user or database in the verified URL.
  for (const name of Object.keys(env)) {
    if (name === 'PGPASSFILE' && typeof env[name] === 'string' && isAbsolute(env[name])) continue;
    if (/^PG/.test(name)) delete env[name];
  }
  return { url: match[0], user: match[1], port: match[2], database: match[3] };
}

const psqlArgs = () => ['-X', '-q', '-At', '-v', 'ON_ERROR_STOP=1', localDatabase().url, '-f', '-'];

/** Run one text in psql and say how it ended, without throwing on an SQL error. */
export function trySql(sql) {
  const r = spawnSync('psql', psqlArgs(), { input: sql, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  if (r.error) throw r.error;
  return { ok: r.status === 0, text: r.stdout + r.stderr };
}

/** Call `run` while another session keeps a transaction open in which it has run `sql`. */
export async function whileOpen(sql, run) {
  const other = spawn('psql', psqlArgs(), { stdio: ['pipe', 'pipe', 'inherit'] });
  const closed = new Promise((done) => other.once('close', done));
  other.stdin.on('error', () => {}); // it ended early, which `closed` reports
  try {
    const open = new Promise((yes, no) => {
      other.once('error', no);
      other.stdout.on('data', (chunk) => { if (String(chunk).includes('transaction is open')) yes(); });
      closed.then(() => no(new Error('the other session ended before it had run its SQL')));
    });
    other.stdin.write(`BEGIN;\n${sql}\n\\echo transaction is open\n`);
    await open;
    return await run();
  } finally {
    other.stdin.end('ROLLBACK;\n');
    await closed;
  }
}
