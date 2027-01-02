"""Exercise the exact injected JavaScript in Node against simulated device outcomes."""
from pathlib import Path
from runpy import run_path
from subprocess import run

code = run_path(str(Path(__file__).with_name('prepare-control.py')))
js = """
const assert = require('node:assert/strict')
const parts = [{url: 'https://private.invalid/storage/v1/object/upload/sign/file'}]
const dir = 'file:///fixture/'
const _putPartsInBackground = {}
let requests = 0, deleted = 0, staged = []
const check = function* (fs, owner) {
  PATCH_BATCH
  staged.push('batch')
}
const single = function* (owner) {
  PATCH_SINGLE
  staged.push('individual')
}
async function batch(owner, outcome) {
  const fs = {
    async qaControlDownload(url) {
      ++requests
      assert.equal(url, 'https://private.invalid/check-first-part')
      if (outcome instanceof Error) throw outcome
      return outcome
    },
    async deleteAsync() { ++deleted },
  }
  const gen = check(fs,owner)
  let next=gen.next()
  while(!next.done) {
    let result
    try { result = await next.value }
    catch (e) { next = gen.throw(e); continue }
    next = gen.next(result)
  }
}
async function test() {
  for (const failure of [undefined, {status:409}, new Error('timeout')]) {
    await assert.rejects(batch('one',failure), /prerequisite|timeout/)
    assert.throws(()=>single('one').next(), /No single PUT/)
    assert.deepEqual(staged, [])
    assert.equal(requests, deleted)
  }
  await batch('one',{status:200})
  single('one').next()
  await batch('one', new Error('unexpected extra wait for the refreshed links'))
  assert.deepEqual(staged,['batch','individual','batch'])
  assert.equal(requests,4)
  assert.throws(()=>single('two').next(),/No single PUT/)
  await batch('two',{status:200})
  assert.equal(requests,5)
  assert.equal(deleted,5)
  console.log('Blocked single and batch staging after missing response, 409 and timeout. Same slot refresh passed. New slot checked.')
}
test().catch(e=>{console.error(e);process.exitCode=1})
"""
run(['node', '-'], input=js.replace('PATCH_BATCH', code['CHECK']).replace('PATCH_SINGLE', code['GUARD']), text=True, check=True)
