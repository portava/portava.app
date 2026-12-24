import assert from 'node:assert/strict';
import { it } from 'node:test';
import { sourceInEnglish } from '../testing/sourceInEnglish.ts';

it('puts the English words back where the code shows them, and leaves everything else alone', () => {
  assert.equal(
    sourceInEnglish("// top\nconst a = <T label={tr('common.appName')}>{tr('common.appName')}</T>; say(tr('common.appName'), other('common.appName'));\n"),
    "// top\nconst a = <T label=\"Portava\">Portava</T>; say('Portava', other('common.appName'));\n",
  );
});

it('refuses a key that no language file has, so a test cannot pass on a missing text', () => {
  assert.throws(() => sourceInEnglish("tr('common.nothingLikeThis')"), /not in the English language file/);
});
