import {
  ChangeDetectorRef,
  Component,
  EventEmitter,
  Input,
  OnChanges,
  OnDestroy,
  Output,
  SimpleChanges,
  inject
} from '@angular/core';
import { CommonModule } from '@angular/common';
import { firstValueFrom } from 'rxjs';
import { ApiService } from '../../../core/api/api.service';
import { FileOutputService, saveBlob } from '../../../core/platform/file-output';
import { SvgIconDirective } from '../../icons/svg-icon.directive';
import { ConfirmDialogService } from '../confirm-dialog/confirm-dialog.component';
import { ToastService } from '../toast/toast.component';
import { AuthService } from '../../../core/auth/auth.service';
import { isServerUnreachable } from '../../../core/services/server-reachability';
import { viewedFiles } from '../../../core/services/offline/viewed-file-cache';
import { faNumber } from '../../../core/utils/fa-number';

export interface AttachmentItem {
  id: number;
  entity_kind: string;
  entity_id: string;
  label: string;
  order: number;
  description: string;
  original_name: string;
  size: number;
  content_type: string;
  status: string;
  uploaded_by_name?: string;
  created_at: string;
  download_url: string;
}

/**
 * پیوست‌های یک موجودیت (فهرست، آپلود، جایگزینی، حذف، دانلود).
 * دانلود و پیش‌نمایش همیشه با توکن و از راه HttpClient انجام می‌شود، نه پیوند ساده.
 */
@Component({
  selector: 'app-attachments',
  standalone: true,
  imports: [CommonModule, SvgIconDirective],
  templateUrl: './attachments.component.html'
})
export class AttachmentsComponent implements OnChanges, OnDestroy {
  @Input({ required: true }) kind!: string;
  @Input({ required: true }) entityId!: string | number;
  @Input() canEdit = false;
  @Input() label?: string;
  @Input() accept?: string;
  @Input() single = false;
  @Input() imagePreview = false;
  @Output() changed = new EventEmitter<void>();
  /** شمار پیوست‌ها پس از هر بار خواندن موفق (برای سرخط کادر میزبان) */
  @Output() countChange = new EventEmitter<number>();

  private api = inject(ApiService);
  private confirmDialog = inject(ConfirmDialogService, { optional: true });
  private toast = inject(ToastService, { optional: true });
  private cdr = inject(ChangeDetectorRef);
  private readonly fileOutput = inject(FileOutputService);
  private readonly auth = inject(AuthService, { optional: true });

  items: AttachmentItem[] = [];
  loading = false;
  error = '';
  busy = false;
  readonly canShare = this.fileOutput.canShareFiles();
  previews: Record<number, string> = {};
  private replaceTargetId: number | null = null;
  private loadSeq = 0;

  ngOnChanges(changes: SimpleChanges): void {
    if (changes['kind'] || changes['entityId'] || changes['label']) {
      void this.load();
    }
  }

  ngOnDestroy(): void {
    this.revokePreviews();
  }

  get allowMultiple(): boolean {
    return !this.single && this.replaceTargetId === null;
  }

  get uploadLabel(): string {
    return this.single && this.items.length > 0 ? 'جایگزینی' : 'بارگذاری';
  }

  formatSize(bytes: number): string {
    const n = Number(bytes) || 0;
    if (n >= 1048576) {
      return `${faNumber(n / 1048576, { maximumFractionDigits: 1 })} مگابایت`;
    }
    return `${faNumber(Math.max(1, Math.round(n / 1024)))} کیلوبایت`;
  }

  isImage(item: AttachmentItem): boolean {
    return (item.content_type || '').startsWith('image/');
  }

  async load(): Promise<void> {
    if (this.kind == null || this.entityId == null || this.entityId === '') return;
    const seq = ++this.loadSeq;
    this.loading = true;
    this.error = '';
    this.cdr.markForCheck();
    const params: Record<string, unknown> = { kind: this.kind, id: this.entityId };
    if (this.label) params['label'] = this.label;
    try {
      const res = await firstValueFrom(this.api.get<AttachmentItem[]>('attachments', params));
      if (seq !== this.loadSeq) return;
      this.items = Array.isArray(res) ? res : [];
      this.loading = false;
      this.cdr.markForCheck();
      this.countChange.emit(this.items.length);
      if (this.imagePreview) void this.loadPreviews(seq);
    } catch (err) {
      if (seq !== this.loadSeq) return;
      this.loading = false;
      this.error = this.messageOf(err, 'خطا در بارگذاری پیوست‌ها');
      this.cdr.markForCheck();
    }
  }

  private apiPath(url: string): string {
    return url.replace(/^\/?api\//, '');
  }

  private async loadPreviews(seq: number): Promise<void> {
    this.revokePreviews();
    for (const item of this.items) {
      if (!this.isImage(item)) continue;
      try {
        const blob = await this.fetchFile(item);
        if (seq !== this.loadSeq) return;
        this.previews[item.id] = URL.createObjectURL(blob);
        this.cdr.markForCheck();
      } catch {
        /* پیش‌نمایش اختیاری است */
      }
    }
  }

  /**
   * فایل پیوست از سرور؛ هر بار دریافت موفق یک رونوشت برای همین کاربر روی دستگاه می‌ماند (طرح ۳.۸)
   * و وقتی سرور در دسترس نیست همان رونوشت برگردانده می‌شود. کلید اندازه را هم دارد تا فایل جایگزین‌شده
   * با رونوشت کهنه اشتباه نشود.
   */
  private async fetchFile(item: AttachmentItem): Promise<Blob> {
    const uid = this.auth?.user()?.id;
    const key = `att:${item.id}:${item.size}`;
    try {
      const blob = await firstValueFrom(this.api.download(this.apiPath(item.download_url)));
      void viewedFiles.put(uid, key, blob);
      return blob;
    } catch (err) {
      const status = (err as { status?: unknown })?.status;
      if (typeof status === 'number' && isServerUnreachable(status)) {
        const cached = await viewedFiles.get(uid, key);
        if (cached) return cached;
      }
      throw err;
    }
  }

  private revokePreviews(): void {
    Object.values(this.previews).forEach((u) => URL.revokeObjectURL(u));
    this.previews = {};
  }

  private messageOf(err: unknown, fallback: string): string {
    const e = (err as { error?: { detail?: string; file?: string[] } })?.error;
    if (e?.detail) return e.detail;
    if (Array.isArray(e?.file) && e.file[0]) return e.file[0];
    return fallback;
  }

  async download(item: AttachmentItem): Promise<void> {
    if (this.busy) return;
    this.busy = true;
    try {
      const blob = await this.fetchFile(item);
      await saveBlob(blob, item.original_name || 'attachment');
    } catch (err) {
      this.toast?.error(this.messageOf(err, 'دانلود پیوست انجام نشد'));
    } finally {
      this.busy = false;
      this.cdr.markForCheck();
    }
  }

  async share(item: AttachmentItem): Promise<void> {
    if (this.busy) return;
    this.busy = true;
    try {
      let blob: Blob;
      try {
        blob = await this.fetchFile(item);
      } catch (err) {
        this.toast?.error(this.messageOf(err, 'اشتراک‌گذاری پیوست انجام نشد'));
        return;
      }
      try {
        await this.fileOutput.shareBlob(blob, item.original_name || 'attachment');
      } catch {
        /* file-output پیام خطا را نشان داده است */
      }
    } finally {
      this.busy = false;
      this.cdr.markForCheck();
    }
  }

  pickFile(input: HTMLInputElement, replaceId: number | null = null): void {
    this.replaceTargetId = replaceId;
    input.multiple = !this.single && replaceId === null;
    input.value = '';
    input.click();
  }

  async onFileChosen(event: Event): Promise<void> {
    const input = event.target as HTMLInputElement;
    const files = Array.from(input.files ?? []);
    input.value = '';
    if (!files.length || this.busy) return;
    const replaceId = this.replaceTargetId ?? (this.single && this.items.length > 0 ? this.items[0].id : null);
    this.replaceTargetId = null;
    this.busy = true;
    this.cdr.markForCheck();
    try {
      if (replaceId != null) {
        const form = new FormData();
        form.append('file', files[0]);
        await firstValueFrom(this.api.upload(`attachments/${replaceId}/replace`, form));
        this.toast?.success('پیوست جایگزین شد');
      } else {
        let uploaded = 0;
        let firstErr: unknown = null;
        for (const file of files) {
          const form = new FormData();
          form.append('file', file);
          form.append('kind', this.kind);
          form.append('id', String(this.entityId));
          if (this.label) form.append('label', this.label);
          try {
            await firstValueFrom(this.api.upload('attachments', form));
            uploaded++;
          } catch (err) {
            if (!firstErr) firstErr = err;
          }
        }
        if (uploaded > 0) {
          this.toast?.success(uploaded === 1 ? 'پیوست بارگذاری شد' : `${faNumber(uploaded)} پیوست بارگذاری شد`);
        }
        if (firstErr) {
          this.toast?.error(this.messageOf(firstErr, 'بارگذاری پیوست انجام نشد'));
        }
      }
      this.changed.emit();
      await this.load();
    } catch (err) {
      this.toast?.error(this.messageOf(err, 'بارگذاری پیوست انجام نشد'));
    } finally {
      this.busy = false;
      this.cdr.markForCheck();
    }
  }

  async remove(item: AttachmentItem): Promise<void> {
    if (this.busy) return;
    const ok = await this.confirmDialog?.open({
      title: 'حذف پیوست',
      message: `پیوست «${item.original_name}» حذف شود؟`,
      confirmText: 'حذف',
      type: 'danger'
    });
    if (ok !== true) return;
    this.busy = true;
    this.cdr.markForCheck();
    try {
      await firstValueFrom(this.api.delete(`attachments/${item.id}`));
      this.toast?.success('پیوست حذف شد');
      this.changed.emit();
      await this.load();
    } catch (err) {
      this.toast?.error(this.messageOf(err, 'حذف پیوست انجام نشد'));
    } finally {
      this.busy = false;
      this.cdr.markForCheck();
    }
  }
}
