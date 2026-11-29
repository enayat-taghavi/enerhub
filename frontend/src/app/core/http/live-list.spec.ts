// @vitest-environment jsdom
import { Subject, filter } from 'rxjs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { watchLiveList } from './live-list';
import { expandDocumentChanged, type DocumentChangedEvent } from './websocket.service';

/** طرح تغییر زنده (Documents/Live_Updates) گام ۴: ابزار مشترک فهرست زنده و باز کردن پیام چندسندی. */

function fakeWs() {
  const docs$ = new Subject<DocumentChangedEvent & { company_id?: number }>();
  const resume$ = new Subject<void>();
  const calls: Array<{ types: readonly string[]; allCompanies: boolean }> = [];
  return {
    docs$,
    resume$,
    calls,
    ws: {
      documentChanges$: (types: readonly string[], opts?: { allCompanies?: boolean }) => {
        calls.push({ types, allCompanies: !!opts?.allCompanies });
        return docs$.pipe(filter(ev => types.includes(ev.doc_type)));
      },
      liveRefresh$: () => resume$.asObservable(),
    },
  };
}

const ev = (doc_id: number, doc_type = 'thing', action = 'updated'): DocumentChangedEvent =>
  ({ type: 'document_changed', doc_type, doc_id, action });

describe('watchLiveList', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('merges close events into one reload with the batch', () => {
    const f = fakeWs();
    const reload = vi.fn();
    const sub = watchLiveList({ ws: f.ws as any, docTypes: ['thing'], reload });
    f.docs$.next(ev(1));
    f.docs$.next(ev(2));
    f.docs$.next(ev(3, 'other'));
    expect(reload).not.toHaveBeenCalled();
    vi.advanceTimersByTime(600);
    expect(reload).toHaveBeenCalledTimes(1);
    expect(reload.mock.calls[0][0].map((e: DocumentChangedEvent) => e.doc_id)).toEqual([1, 2]);
    sub.unsubscribe();
  });

  it('drops events that do not match the page', () => {
    const f = fakeWs();
    const reload = vi.fn();
    watchLiveList({ ws: f.ws as any, docTypes: ['thing'], reload, matches: e => e.doc_id === 7 });
    f.docs$.next(ev(1));
    vi.advanceTimersByTime(1000);
    expect(reload).not.toHaveBeenCalled();
    f.docs$.next(ev(7));
    vi.advanceTimersByTime(600);
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('a reconnect or app resume reloads with an empty batch', () => {
    const f = fakeWs();
    const reload = vi.fn();
    watchLiveList({ ws: f.ws as any, docTypes: ['thing'], reload });
    f.docs$.next(ev(1));
    f.resume$.next();
    vi.advanceTimersByTime(600);
    expect(reload).toHaveBeenCalledWith([]);
  });

  it('never overwrites unsaved edits: calls onConflict instead of reload', () => {
    const f = fakeWs();
    const reload = vi.fn();
    const onConflict = vi.fn();
    let dirty = true;
    watchLiveList({ ws: f.ws as any, docTypes: ['thing'], reload, isDirty: () => dirty, onConflict });
    f.docs$.next(ev(1));
    vi.advanceTimersByTime(600);
    expect(reload).not.toHaveBeenCalled();
    expect(onConflict).toHaveBeenCalledTimes(1);
    // a second burst during the same edit: no second toast
    f.docs$.next(ev(2));
    vi.advanceTimersByTime(600);
    expect(onConflict).toHaveBeenCalledTimes(1);
    expect(reload).not.toHaveBeenCalled();
    // the edit ends: the missed change is read once, by itself
    dirty = false;
    vi.advanceTimersByTime(1500);
    expect(reload).toHaveBeenCalledTimes(1);
    expect(reload).toHaveBeenCalledWith([]);
    vi.advanceTimersByTime(5000);
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('passes allCompanies through and stops after unsubscribe', () => {
    const f = fakeWs();
    const reload = vi.fn();
    const sub = watchLiveList({ ws: f.ws as any, docTypes: ['thing'], reload, allCompanies: true });
    expect(f.calls[0].allCompanies).toBe(true);
    f.docs$.next(ev(1));
    sub.unsubscribe();
    vi.advanceTimersByTime(1000);
    expect(reload).not.toHaveBeenCalled();
  });

  it('dedicated older events (eventTypes) reload the same way and respect skipLiveEvent', () => {
    const raw$ = new Subject<any>();
    const reload = vi.fn();
    const ws = {
      documentChanges$: () => new Subject<DocumentChangedEvent>(),
      liveRefresh$: () => new Subject<void>(),
      notifications$: raw$,
      skipLiveEvent: (m: any) => m.company_id === 9,
      isOwnTabEvent: () => false,
    };
    watchLiveList({ ws: ws as any, docTypes: [], eventTypes: ['count_task_update'], reload,
      matches: (m: any) => m.warehouse_id === 3 });
    raw$.next({ type: 'count_task_update', warehouse_id: 4 });
    raw$.next({ type: 'count_task_update', warehouse_id: 3, company_id: 9 });
    raw$.next({ type: 'other', warehouse_id: 3 });
    vi.advanceTimersByTime(700);
    expect(reload).not.toHaveBeenCalled();
    raw$.next({ type_str: 'count_task_update', warehouse_id: 3, task_id: 5 });
    vi.advanceTimersByTime(600);
    expect(reload).toHaveBeenCalledTimes(1);
    expect(reload.mock.calls[0][0][0].task_id).toBe(5);
  });

  it('works without a socket service', () => {
    expect(() => watchLiveList({ ws: null, docTypes: ['thing'], reload: () => {} }).unsubscribe()).not.toThrow();
  });
});

describe('expandDocumentChanged', () => {
  it('splits a multi-document message into the old single-document shape', () => {
    const out = expandDocumentChanged({
      type: 'document_changed', type_str: 'document_changed', doc_type: 'thing', doc_id: null, action: 'bulk',
      company_id: 5, client_tab_id: 't',
      docs: [{ doc_id: 1, action: 'updated', status: 'a', section_id: 2 }, { doc_id: 3, action: 'deleted' }],
    });
    expect(out).toEqual([
      { type: 'document_changed', type_str: 'document_changed', doc_type: 'thing', doc_id: 1, action: 'updated',
        status: 'a', section_id: 2, company_id: 5, client_tab_id: 't' },
      { type: 'document_changed', type_str: 'document_changed', doc_type: 'thing', doc_id: 3, action: 'deleted',
        status: null, section_id: null, company_id: 5, client_tab_id: 't' },
    ]);
  });

  it('leaves single-document and other messages alone', () => {
    expect(expandDocumentChanged({ type: 'document_changed', doc_type: 'x', doc_id: 1 })).toBeNull();
    expect(expandDocumentChanged({ type: 'sync_changed', docs: [] })).toBeNull();
    expect(expandDocumentChanged(null)).toBeNull();
  });
});
