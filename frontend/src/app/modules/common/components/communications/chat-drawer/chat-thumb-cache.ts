/**
 * Chat attachment thumbnail cache so seen messages keep their picture offline (q3); a thin wrapper over
 * the shared viewed-file cache (per-user keys, thumbnails only, insertion-order cap of CHAT_THUMB_CACHE_MAX).
 */
import { createViewedFileCache } from '../../../../../core/services/offline/viewed-file-cache';

export const CHAT_THUMB_CACHE_NAME = 'chat-thumbs-v1';
export const CHAT_THUMB_CACHE_MAX = 300;

const thumbCache = createViewedFileCache({
  cacheName: CHAT_THUMB_CACHE_NAME,
  keyPrefix: '/__chat-thumb__',
  indexKey: 'chat_thumb_cache_index_v1',
  maxEntries: CHAT_THUMB_CACHE_MAX,
  defaultType: 'image/webp',
});

export const putChatThumb = thumbCache.put;
export const getChatThumb = thumbCache.get;
