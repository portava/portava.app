/** lib/intel/captureErrors — which refusals a retry can fix. */
import { intelWriteErrorCopy, isConsentRefusal } from '../captureErrors.ts';

describe('intelWriteErrorCopy', () => {
  it('consent refusals (403 on capture, invalid_payload on confirm) are not retryable and name Settings', () => {
    for (const f of [{ code: 'forbidden', error: 'consent_required' }, { code: 'invalid_payload', error: 'consent_required' }]) {
      expect(isConsentRefusal(f)).toBe(true);
      const c = intelWriteErrorCopy(f, 'send');
      expect(c.retryable).toBe(false);
      expect(c.message).toMatch(/Settings/);
    }
  });
  it('a refused shape, a missing row, a disabled surface and an admin gate are not retryable', () => {
    for (const f of [{ code: 'invalid_payload', error: 'x' }, { code: 'not_found' }, { code: 'feature_disabled' }, { code: 'forbidden', error: 'Admin role required' }, { error: 'not_configured' }]) {
      expect(intelWriteErrorCopy(f, 'propose').retryable).toBe(false);
    }
    expect(intelWriteErrorCopy({ code: 'forbidden', error: 'Admin role required' }, 'submit').message).not.toMatch(/Settings/);
  });
  it('keeps a readable conflict and replaces a raw error code', () => {
    const explain = (error: string) => intelWriteErrorCopy({ code: 'conflict', reason: 'claim_over', error }, 'send');
    expect(explain('This moment has ended.').message).toBe('This moment has ended.');
    expect(explain('claim_over')).toEqual({ message: 'This has changed in the meantime. Open it again to see how it is now.', retryable: false });
  });
  it('a db_error or a network failure is retryable and says so', () => {
    for (const f of [{ code: 'db_error' }, { error: 'network_error' }, {}]) {
      const c = intelWriteErrorCopy(f, 'record');
      expect(c.retryable).toBe(true);
      expect(c.message).toBe('This could not be saved. Tap to try again.');
    }
  });
  it('does not say that something was not sent when nobody knows', () => {
    const c = intelWriteErrorCopy({ error: 'Request timed out. Try again.', unconfirmed: true }, 'send');
    expect(c).toEqual({ message: 'We could not confirm this. Check your connection, then tap to try again.', retryable: true });
    expect(intelWriteErrorCopy({ code: 'feature_disabled', unconfirmed: true }, 'send').message).toMatch(/turned off/); // what the server did say counts more
  });
});
