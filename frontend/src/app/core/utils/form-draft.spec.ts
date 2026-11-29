// @vitest-environment node
import { describe, it, expect, beforeEach, afterEach, beforeAll, vi } from 'vitest';
import { indexedDB as fakeIndexedDB, IDBKeyRange as FakeIDBKeyRange } from 'fake-indexeddb';
import Dexie from 'dexie';
import { FormDraft, clearAllFormDrafts, type DraftAttachment } from './form-draft';

function memoryStorage(): Storage {
  let store: Record<string, string> = {};
  return {
    getItem: (k: string) => store[k] ?? null,
    setItem: (k: string, v: string) => { store[k] = String(v); },
    removeItem: (k: string) => { delete store[k]; },
    clear: () => { store = {}; },
    get length() { return Object.keys(store).length; },
    key: (i: number) => Object.keys(store)[i] ?? null,
  } as Storage;
}

interface F { title: string; amount: number | null }

function makeForm(user: () => number | null = () => 7, recordId: () => number | null = () => null) {
  const form = { value: { title: '', amount: null } as F, version: 'v1', resets: 0 };
  const draft = new FormDraft<F>({
    form: 'spec-form',
    userId: user,
    recordId,
    version: () => form.version,
    snapshot: () => ({ ...form.value }),
    apply: v => { form.value = { ...v }; },
    reset: () => { form.resets++; form.value = { title: '', amount: null }; draft.start(); },
  });
  return { form, draft };
}

describe('FormDraft', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    Object.defineProperty(globalThis, 'localStorage', { value: memoryStorage(), configurable: true, writable: true });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('saves after the user types and brings it back on a fresh form', () => {
    const a = makeForm();
    expect(a.draft.start()).toBe(false);
    a.form.value.title = 'خرید کاغذ';
    a.draft.touch();
    vi.advanceTimersByTime(600);
    a.draft.destroy();

    const b = makeForm();
    expect(b.draft.start()).toBe(true);
    expect(b.form.value.title).toBe('خرید کاغذ');
    expect(b.draft.restored()).toBe(true);
    expect(b.draft.stale()).toBe(false);
  });

  it('does not save when the user never touched the form (background loads only)', () => {
    const a = makeForm();
    a.draft.start();
    a.form.value.amount = 5; // مثلاً پیش‌فرضی که بعد از بارگذاری نشست
    a.draft.destroy();
    expect(localStorage.length).toBe(0);
  });

  it('a draft equal to the starting form is removed, not restored', () => {
    const a = makeForm();
    a.draft.start();
    a.form.value.title = 'x';
    a.draft.touch();
    a.form.value.title = '';
    a.draft.saveNow();
    expect(localStorage.length).toBe(0);
  });

  it('finish() after a successful save deletes the draft and stops saving on destroy', () => {
    const a = makeForm();
    a.draft.start();
    a.form.value.title = 'ثبت شد';
    a.draft.touch();
    a.draft.saveNow();
    expect(localStorage.length).toBe(1);
    a.draft.finish();
    a.draft.destroy();
    expect(localStorage.length).toBe(0);
  });

  it('discard() deletes the draft and resets the form', () => {
    const a = makeForm();
    a.draft.start();
    a.form.value.title = 'دور بریز';
    a.draft.touch();
    a.draft.destroy();
    const b = makeForm();
    b.draft.start();
    b.draft.discard();
    expect(b.form.resets).toBe(1);
    expect(b.form.value.title).toBe('');
    expect(b.draft.restored()).toBe(false);
    expect(localStorage.length).toBe(0);
  });

  it('marks stale when the record changed after the draft was written', () => {
    const a = makeForm(() => 7, () => 42);
    a.draft.start();
    a.form.value.title = 'ویرایش';
    a.draft.touch();
    a.draft.destroy();
    const b = makeForm(() => 7, () => 42);
    b.form.version = 'v2';
    expect(b.draft.start()).toBe(true);
    expect(b.draft.stale()).toBe(true);
  });

  it('keys by user and record: another user or record sees nothing; no user means no save', () => {
    const a = makeForm(() => 7, () => 1);
    a.draft.start();
    a.form.value.title = 'مال کاربر ۷';
    a.draft.touch();
    a.draft.destroy();
    expect(makeForm(() => 8, () => 1).draft.start()).toBe(false);
    expect(makeForm(() => 7, () => 2).draft.start()).toBe(false);

    let user: number | null = 9;
    const c = makeForm(() => user);
    c.draft.start();
    c.form.value.title = 'بعد از خروج';
    c.draft.touch();
    user = null; // خروج از حساب
    c.draft.destroy();
    expect(makeForm(() => 9).draft.start()).toBe(false);
  });

  it('clearAllFormDrafts() removes only drafts', () => {
    localStorage.setItem('other', '1');
    const a = makeForm();
    a.draft.start();
    a.form.value.title = 'x';
    a.draft.touch();
    a.draft.saveNow();
    clearAllFormDrafts();
    expect(localStorage.length).toBe(1);
    expect(localStorage.getItem('other')).toBe('1');
  });
});

describe('FormDraft attachments', () => {
  beforeAll(() => {
    (Dexie as any).dependencies.indexedDB = fakeIndexedDB;
    (Dexie as any).dependencies.IDBKeyRange = FakeIDBKeyRange;
    (globalThis as any).indexedDB = fakeIndexedDB;
  });
  beforeEach(() => {
    Object.defineProperty(globalThis, 'localStorage', { value: memoryStorage(), configurable: true, writable: true });
  });

  const wait = () => new Promise(r => setTimeout(r, 30));

  function makeFileForm(recordId = 1) {
    const form = { value: { title: '', amount: null } as F, files: [] as DraftAttachment[] };
    const draft = new FormDraft<F>({
      form: 'spec-files',
      userId: () => 7,
      recordId: () => recordId,
      snapshot: () => ({ ...form.value }),
      apply: v => { form.value = { ...v }; },
      attachments: {
        snapshot: () => form.files,
        apply: items => { form.files = items; },
      },
    });
    return { form, draft };
  }

  it('picked files survive leaving and come back with the form', async () => {
    const a = makeFileForm(11);
    a.draft.start();
    a.form.files = [{ id: 'd1', name: 'kart.pdf', type: 'application/pdf', blob: new Blob(['pdf-bytes']), meta: { doc: 'id_card' } }];
    a.draft.touch();
    expect(await a.draft.flush()).toBe(true);
    a.draft.destroy();

    const b = makeFileForm(11);
    b.draft.start();
    await wait();
    expect(b.draft.restored()).toBe(true);
    expect(b.form.files.length).toBe(1);
    expect(b.form.files[0].name).toBe('kart.pdf');
    expect((b.form.files[0].meta as any).doc).toBe('id_card');
    expect(b.form.files[0].blob.size).toBe('pdf-bytes'.length);
  });

  it('finish() and discard() drop the stored files', async () => {
    const a = makeFileForm(12);
    a.draft.start();
    a.form.files = [{ id: 'd1', name: 'a.txt', type: 'text/plain', blob: new Blob(['x']) }];
    a.draft.touch();
    await a.draft.flush();
    a.draft.finish();
    await a.draft.flush();
    const b = makeFileForm(12);
    b.draft.start();
    await wait();
    expect(b.draft.restored()).toBe(false);
    expect(b.form.files.length).toBe(0);
  });

  it('logout clears stored files too', async () => {
    const a = makeFileForm(13);
    a.draft.start();
    a.form.files = [{ id: 'd1', name: 'a.txt', type: 'text/plain', blob: new Blob(['x']) }];
    a.draft.touch();
    await a.draft.flush();
    clearAllFormDrafts();
    await wait();
    const b = makeFileForm(13);
    b.draft.start();
    await wait();
    expect(b.form.files.length).toBe(0);
  });
});

describe('countFormDrafts (warning before logout)', () => {
  beforeAll(() => {
    (Dexie as any).dependencies.indexedDB = fakeIndexedDB;
    (Dexie as any).dependencies.IDBKeyRange = FakeIDBKeyRange;
    (globalThis as any).indexedDB = fakeIndexedDB;
  });
  beforeEach(async () => {
    Object.defineProperty(globalThis, 'localStorage', { value: memoryStorage(), configurable: true, writable: true });
    clearAllFormDrafts();
    await new Promise(r => setTimeout(r, 20));
  });

  it('counts only this user drafts, including typing not yet saved on an open form', async () => {
    const { countFormDrafts } = await import('./form-draft');
    expect(await countFormDrafts(77)).toBe(0);
    const a = makeForm(() => 77, () => 1);
    a.draft.start();
    a.form.value.title = 'typed just now';
    a.draft.touch(); // still in the 500 ms pause
    const other = makeForm(() => 88, () => 2);
    other.draft.start();
    other.form.value.title = 'someone else';
    other.draft.touch();
    other.draft.saveNow();
    expect(await countFormDrafts(77)).toBe(1);
    expect(await countFormDrafts(null)).toBe(0);
    a.draft.destroy();
    other.draft.destroy();
  });
});
