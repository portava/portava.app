// The only database these scripts may use: one on this machine, named in full by LOCAL_DB_URL.
// psql takes the real address from more places than the host in the URL. "?host=", "?service=",
// a second host after a comma, and the PG* variables can each send it elsewhere. So the URL may
// hold nothing but user, 127.0.0.1, port and database, and the PG* variables are removed.
export function localDatabase(env = process.env) {
  const match = /^postgres(?:ql)?:\/\/(\w+)@127\.0\.0\.1:(\d{1,5})\/(\w+)$/.exec(env.LOCAL_DB_URL ?? '');
  if (!match) throw new Error('LOCAL_DB_URL must be exactly postgresql://<user>@127.0.0.1:<port>/<database>; disposable local databases only');
  for (const name of Object.keys(env)) if (/^PG/.test(name)) delete env[name];
  return { url: match[0], user: match[1], port: match[2], database: match[3] };
}
