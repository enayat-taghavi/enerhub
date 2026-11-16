import { describe, expect, it } from 'vitest';
import { IDEMPOTENCY_HEADER, SubmitKey, idempotencyHeaders } from './submit-key';

describe('SubmitKey', () => {
  it('keeps the same key for the same body after the server was unreachable', () => {
    const key = new SubmitKey();
    const first = key.for({ amount: 1000 });
    key.settle({ status: 0 });
    expect(key.for({ amount: 1000 })).toBe(first);
    key.settle({ status: 530 });
    expect(key.for({ amount: 1000 })).toBe(first);
  });

  it('renews the key after any server answer (success or error)', () => {
    const key = new SubmitKey();
    const first = key.for({ amount: 1000 });
    key.settle({ status: 400 });
    const second = key.for({ amount: 1000 });
    expect(second).not.toBe(first);
    key.settle();
    expect(key.for({ amount: 1000 })).not.toBe(second);
  });

  it('a changed body gets a new key even after an unreachable answer', () => {
    const key = new SubmitKey();
    const first = key.for({ amount: 1000 });
    key.settle({ status: 0 });
    expect(key.for({ amount: 2000 })).not.toBe(first);
  });

  it('a different file in the body counts as a changed body', () => {
    const key = new SubmitKey();
    const a = new File(['a'], 'a.pdf', { lastModified: 1 });
    const b = new File(['bb'], 'b.pdf', { lastModified: 2 });
    const first = key.for({ id: 1, receipt: a });
    key.settle({ status: 0 });
    expect(key.for({ id: 1, receipt: a })).toBe(first);
    expect(key.for({ id: 1, receipt: b })).not.toBe(first);

    const fdKey = new SubmitKey();
    const fd1 = new FormData();
    fd1.append('title', 't');
    fd1.append('attachment', a);
    const k1 = fdKey.for(fd1);
    fdKey.settle({ status: 0 });
    const fd2 = new FormData();
    fd2.append('title', 't');
    fd2.append('attachment', b);
    expect(fdKey.for(fd2)).not.toBe(k1);
  });

  it('builds the header only when a key is given', () => {
    expect(idempotencyHeaders('abc-12345')).toEqual({ [IDEMPOTENCY_HEADER]: 'abc-12345' });
    expect(idempotencyHeaders(undefined)).toBeUndefined();
  });
});
