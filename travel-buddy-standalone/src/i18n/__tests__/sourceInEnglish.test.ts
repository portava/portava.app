import assert from 'node:assert/strict';
import { it } from 'node:test';
import { sourceInEnglish } from '../testing/sourceInEnglish.ts';

it('puts the English words back where the code shows them, and leaves everything else alone', () => {
  assert.equal(
    sourceInEnglish("// top\nconst a = <T label={tr('stamps.portava')}>{tr('stamps.portava')}</T>; say(tr('stamps.portava'), other('stamps.portava'));\n"),
    "// top\nconst a = <T label=\"PORTAVA\">PORTAVA</T>; say('PORTAVA', other('stamps.portava'));\n",
  );
});

it('refuses a key that no language file has, so a test cannot pass on a missing text', () => {
  assert.throws(() => sourceInEnglish("tr('common.nothingLikeThis')"), /not in the English language file/);
});

it('gives back both texts of a condition, and leaves every line where it was', () => {
  assert.equal(
    sourceInEnglish("<T label={tr(open ? 'common.close' : 'common.save')}>{tr('auth.howOldAreYou')}</T>;\nsay(tr('stories.storiesUnseen', {\n  name: who,\n  count,\n}));\nlast();"),
    "<T label={open ? 'Close' : 'Save'}>{'How old\\nare you?'}</T>;\nsay(count === 1 ? `${who}, 1 story, unseen` : `${who}, ${count} stories, unseen`\n\n\n);\nlast();",
  );
});
