const {test} = require('node:test');
const assert = require('node:assert/strict');
const {latestLink} = require('./withLatestAndroidLink.js');
const original='class MainActivity : ReactActivity() {\n  override fun onCreate(state: Bundle?) {}\n}';
test('cold links are current when the delegate receives the new intent',()=>{
  const output=latestLink(original);
  assert.equal(latestLink(output),output);
  assert.match(output,/ACTION_VIEW && intent.data != null\) \{\s*setIntent\(intent\)\s*\}\s*super.onNewIntent\(intent\)/);
  assert.equal(output.match(/super.onNewIntent/g).length,1);
});
test('an unknown template or competing handler blocks generation',()=>{
  assert.throws(()=>latestLink('class AppCompatActivity {}'));
  assert.throws(()=>latestLink(original.replace('onCreate','onNewIntent')));
});
