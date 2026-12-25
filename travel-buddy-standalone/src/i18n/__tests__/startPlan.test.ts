import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { APP_LOCALES, LOCALES, type AppLocale } from '../locales.ts';
import { parseStored, planChoice, planRun, type LanguageChoice, type StoredLanguage } from '../startPlan.ts';

const RTL = /^(ar|he|fa|ur)\b/;

/**
 * A phone the way React Native uses it (I18nUtil on Android, RCTI18nUtil on iOS): the two switches are kept between
 * runs, and a run is laid out in the direction they gave when it began.
 */
class Phone {
  allowRTL = true;
  forceRTL = false;
  stored: StoredLanguage = { choice: 'phone', restartedInto: null };
  restarts = 0;
  runIsRTL = false;
  running: AppLocale = 'en';
  /** `mirrors` false: the layout never turns, as in an Android build without supportsRtl. */
  constructor(public tags: string[], readonly mirrors = true) {}

  private follow(plan: ReturnType<typeof planRun>): void {
    if (plan.setDirection) this.allowRTL = this.forceRTL = plan.setDirection === 'rtl';
    if (plan.remember) this.stored = plan.remember;
    if (!plan.restart) return;
    this.restarts += 1;
    assert.ok(this.restarts < 20, 'the app restarts without end');
    this.start();
  }

  /** The direction that the switches and the phone's own language give at this moment. */
  directionNow(): boolean { return this.mirrors && (this.forceRTL || (this.allowRTL && RTL.test(this.tags[0] ?? ''))); }

  /** A run begins. It restarts itself for as long as the plan says so. */
  start(inBackground = false): void {
    this.runIsRTL = this.directionNow();
    const plan = planRun({ stored: this.stored, phoneTags: this.tags, nativeRTL: this.runIsRTL, running: null, inBackground });
    this.running = plan.locale;
    this.follow(plan);
  }

  /** The person opens the app while a run is alive. */
  open(): void {
    this.follow(planRun({ stored: this.stored, phoneTags: this.tags, nativeRTL: this.runIsRTL, running: this.running, inBackground: false }));
  }

  pick(choice: LanguageChoice): void {
    this.follow(planChoice(choice, { phoneTags: this.tags, nativeRTL: this.runIsRTL, running: this.running }));
  }

  /** How many restarts this takes. */
  counting(action: () => void): number {
    this.restarts = 0;
    action();
    return this.restarts;
  }

  shows(): [AppLocale, 'rtl' | 'ltr'] { return [this.running, this.runIsRTL ? 'rtl' : 'ltr']; }
}

const PHONES: [string[], AppLocale][] = [
  [['en-US'], 'en'], [['vi-VN', 'en-VN'], 'vi'], [['ar-EG'], 'ar'], [['de-DE', 'ar-MA'], 'ar'],
  [['he-IL'], 'en'], [['fa-IR', 'vi-VN'], 'vi'], [[], 'en'], [['ko-KR', 'ar-EG'], 'ko'], [['zh-Hans-CN'], 'zh'], [['zh-Hant-TW', 'ar-EG'], 'ar'],
  [['es-MX', 'en-US'], 'es'], [['pt-PT'], 'pt'], [['fr-CA', 'en-CA'], 'fr'], [['ja-JP'], 'ja'], [['th-TH', 'en-TH'], 'th'],
];
const CHOICES: LanguageChoice[] = ['phone', ...APP_LOCALES];

describe('a start', () => {
  it('takes the stored choice, then the languages of the phone, then English', () => {
    for (const [tags, own] of PHONES) {
      for (const choice of CHOICES) {
        const phone = new Phone(tags);
        phone.stored = { choice, restartedInto: null };
        phone.start();
        assert.equal(phone.running, choice === 'phone' ? own : choice, `${tags} ${choice}`);
      }
    }
  });

  it('is laid out right after one restart at most, whatever the switches were, and stays right without another', () => {
    for (const [tags] of PHONES) {
      for (const choice of CHOICES) {
        for (const [allowRTL, forceRTL] of [[true, false], [true, true], [false, false], [false, true]]) {
          const phone = Object.assign(new Phone(tags), { allowRTL, forceRTL, stored: { choice, restartedInto: null } });
          const name = JSON.stringify([tags, choice, allowRTL, forceRTL]);
          assert.ok(phone.counting(() => phone.start()) <= 1, name);
          assert.equal(phone.shows()[1], LOCALES[phone.running].direction, name);
          assert.equal(phone.counting(() => { phone.start(); phone.open(); }), 0, `again ${name}`);
        }
      }
    }
  });

  it('needs no restart on a phone that is already in the language', () => {
    for (const tags of [['ar-SA'], ['vi-VN'], ['en-GB']]) {
      const phone = new Phone(tags);
      assert.equal(phone.counting(() => phone.start()), 0, String(tags));
    }
  });

  it('gives up after one restart when the layout never turns, also at every later start', () => {
    const phone = new Phone(['ar-EG'], false);
    assert.equal(phone.counting(() => phone.start()), 1);
    assert.equal(phone.counting(() => { phone.open(); phone.start(); phone.open(); phone.start(true); phone.open(); }), 0);
    assert.deepEqual(phone.shows(), ['ar', 'ltr']);
  });

  it('may restart again for a later change, once the last one had worked', () => {
    const phone = new Phone(['he-IL']);
    assert.equal(phone.counting(() => phone.start()), 1);
    assert.deepEqual(phone.shows(), ['en', 'ltr']);
    phone.tags = ['ar-EG'];
    assert.equal(phone.counting(() => phone.start()), 1);
    assert.deepEqual(phone.shows(), ['ar', 'rtl']);
  });
});

describe('a run in the background', () => {
  it('is never restarted, but gets the direction ready for the next start', () => {
    const phone = new Phone(['he-IL']);
    assert.equal(phone.counting(() => phone.start(true)), 0);
    assert.deepEqual(phone.shows(), ['en', 'rtl']);
    assert.equal(phone.counting(() => phone.start()), 0);
    assert.deepEqual(phone.shows(), ['en', 'ltr']);
  });

  it('is put right with one restart when the person opens the app before it has ended', () => {
    const phone = new Phone(['he-IL']);
    phone.start(true);
    assert.equal(phone.counting(() => phone.open()), 1);
    assert.deepEqual(phone.shows(), ['en', 'ltr']);
  });
});

describe('a language that changes while the app runs', () => {
  it("follows the phone's settings with one restart, and a choice of the person does not", () => {
    for (const [choice, after] of [['phone', ['ar', 'rtl']], ['en', ['en', 'ltr']]] as const) {
      const phone = new Phone(['en-US']);
      phone.stored = { choice, restartedInto: null };
      phone.start();
      phone.tags = ['ar-EG', 'en-US'];
      const restarts = phone.counting(() => phone.open());
      assert.deepEqual([restarts, phone.shows()], [choice === 'phone' ? 1 : 0, after]);
    }
  });

  it('is not restarted twice into the same language when the first restart did not help', () => {
    const facts = { phoneTags: ['vi-VN'], nativeRTL: false, running: 'en' as const, inBackground: false };
    const first = planRun({ ...facts, stored: { choice: 'phone', restartedInto: null } });
    assert.deepEqual([first.restart, first.remember], [true, { choice: 'phone', restartedInto: 'vi' }]);
    assert.equal(planRun({ ...facts, stored: first.remember }).restart, false);
  });
});

describe('a choice in Settings', () => {
  it('shows after one restart, from any language into any other', () => {
    for (const [tags, own] of PHONES) {
      for (const from of CHOICES) {
        for (const to of CHOICES) {
          const phone = new Phone(tags);
          phone.stored = { choice: from, restartedInto: null };
          phone.start();
          const before = phone.shows();
          const restarts = phone.counting(() => phone.pick(to));
          const wanted = to === 'phone' ? own : to;
          assert.deepEqual(phone.shows(), [wanted, LOCALES[wanted].direction], `${tags} ${from} ${to}`);
          assert.equal(restarts, before[0] === wanted ? 0 : 1, `${tags} ${from} ${to}`);
          assert.equal(phone.stored.choice, to);
        }
      }
    }
  });
});

describe('a picked language', () => {
  it('keeps its direction when the phone changes to a language that runs the other way', () => {
    for (const [before, choice, after] of [['en-US', 'en', 'ar-EG'], ['ar-EG', 'ar', 'en-US']] as const) {
      const phone = new Phone([before]);
      phone.start();
      phone.pick(choice);
      const direction = phone.shows();
      phone.tags = [after];
      // Android lays the running app out again when the phone's language changes.
      assert.equal(phone.directionNow(), phone.runIsRTL, choice);
      assert.equal(phone.counting(() => { phone.open(); phone.start(); }), 0, choice);
      assert.deepEqual(phone.shows(), direction);
    }
  });
});

describe('what is stored', () => {
  it('is read back, and anything else is no choice instead of an error', () => {
    const stored: StoredLanguage = { choice: 'ar', restartedInto: 'ar' };
    assert.deepEqual(parseStored(JSON.stringify(stored)), stored);
    for (const text of [null, '', '{"choice":"a', 'null', '5', '"vi"', '{"choice":"constructor","restartedInto":"xx"}', '{"choice":"de"}']) {
      assert.deepEqual(parseStored(text), { choice: 'phone', restartedInto: null }, String(text));
    }
  });

  it('that cannot be read changes nothing: the language is only a guess then', () => {
    for (const running of [null, 'ar'] as const) {
      const plan = planRun({ stored: null, phoneTags: ['he-IL', 'vi-VN'], nativeRTL: true, running, inBackground: false });
      assert.deepEqual(plan, { locale: 'vi', phoneTag: 'vi-VN', setDirection: null, restart: false, remember: null });
    }
  });
});

describe('the regional format', () => {
  it("is the phone's own for the language of the app when it has one, wherever that is on its list", () => {
    const tagFor = (choice: LanguageChoice, phoneTags: string[]) =>
      planRun({ stored: { choice, restartedInto: null }, phoneTags, nativeRTL: null, running: null, inBackground: false }).phoneTag;
    assert.equal(tagFor('phone', ['en-GB', 'vi-VN']), 'en-GB');
    assert.equal(tagFor('ar', ['en-GB', 'ar-EG', 'ar-SA']), 'ar-EG');
    assert.equal(tagFor('vi', ['en-GB']), 'en-GB');
    assert.equal(tagFor('vi', []), null);
    assert.equal(tagFor('zh', ['zh-Hant-HK', 'en-HK', 'zh-Hans-CN']), 'zh-Hans-CN');
  });
});

it('what a restart leaves for the next run is taken out by that run, whatever it finds, and not by the one before', () => {
  const note = { id: 'r1', at: 1, links: [], tap: null };
  const facts = { phoneTags: ['en-US'], stored: { choice: 'ar', restartedInto: 'ar', note } } as const;
  for (const [nativeRTL, inBackground] of [[true, false], [true, true], [false, false], [false, true]]) {
    const { restart, remember } = planRun({ ...facts, running: null, nativeRTL, inBackground });
    assert.deepEqual([restart, remember && 'note' in remember, remember?.choice], [false, false, 'ar'], `${nativeRTL} ${inBackground}`);
  }
  assert.equal(planRun({ ...facts, running: 'en', nativeRTL: false, inBackground: false }).remember, null);
});
