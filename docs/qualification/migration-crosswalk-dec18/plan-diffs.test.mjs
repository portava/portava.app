import { test } from 'node:test';
import assert from 'node:assert/strict';
import { copyFileSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';

// Run the production orchestration with file-backed stand-ins. A test must
// never connect to a server, even if a developer has PostgreSQL on PATH.
function fixture(t, fault='') {
  const dir=mkdtempSync(join(tmpdir(),'plan-diff-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  copyFileSync(new URL('plan-diffs.sh',import.meta.url),join(dir,'plan-diffs.sh'));
  function stub(name,script) {
    writeFileSync(join(dir,name),'#!/usr/bin/env bash\nset -eu\n'+script+'\n',{mode:0o700});
  }
  stub('prepare-plan-copy.sh',`
    port=$(($1 + 40))
    mkdir "plan-$port"
    touch "plan-$port/postmaster.pid"
    echo check > "$OUT/pg-schema-diff/$port-add.sql"
    echo start "$port" >> log
    if [[ $fault == startup && $port == 54374 ]]; then exit 1; fi`);
  stub('pg_ctl',`
    test "$1" = -D
    echo stop "$(basename "$2")" >> log
    rm "$2/postmaster.pid"`);
  stub('pg-schema-diff',`
    test "$1" = plan
    test "$(ls plan-*/postmaster.pid | wc -l)" -eq 2
    test -e plan-54371/postmaster.pid
    echo diff "$3" "$5" >> log
    if [[ "$3" == *54374* ]]; then
      if [[ $fault == empty ]]; then exit 0; fi
      if [[ $fault == plan ]]; then echo partial; exit 1; fi
    fi
    echo plan-only`);
  stub('psql',`
    case "$*" in
      *-to-release.sql*) echo applied >> log; exit 1;;
      *-add.sql*) echo restore >> log;;
      *) echo compare >> log
         if [[ $fault == drift && "$*" == *54334* ]]; then echo drift; else echo check; fi;;
    esac`);
  return {dir, run:()=>spawnSync('bash',['plan-diffs.sh'],{cwd:dir,encoding:'utf8',
    env:{PATH:dir+':/usr/bin:/bin',RUNNER_TEMP:dir,OUT:join(dir,"out"),fault}})};
}

for (const fault of ['', 'plan', 'empty', 'startup', 'drift']) {
  test('plan copies preserve originals and stop on '+(fault||'success'),t=>{
    const {dir,run}=fixture(t,fault);
    const result=run();
    assert.equal(result.status,fault?1:0,result.stderr);
    const log=readFileSync(join(dir,'log'),'utf8');
    assert.doesNotMatch(log,/applied/);
    for(const port of [54371,54373,54374,54375])
      assert.equal(existsSync(join(dir,'plan-'+port,'postmaster.pid')),false);
    if (fault==='startup' || fault==='drift') return;
    for(const port of [54373,54374,54375])
      assert.ok(log.split('\n').some(row=>row.startsWith('diff ') && row.includes(':'+port+'/') && row.includes(':54371/')));
    assert.equal(log.match(/^restore$/gm)?.length,4);
    assert.equal(log.match(/^compare$/gm)?.length,8);
  });
}

test('refuses an existing server without taking ownership',t=>{
  const {dir,run}=fixture(t);
  writeFileSync(join(dir,'plan-54371'),'existing');
  assert.equal(run().status,1);
  assert.equal(readFileSync(join(dir,'plan-54371'),'utf8'),'existing');
  assert.equal(existsSync(join(dir,'log')),false);
});
