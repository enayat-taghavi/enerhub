/**
 * Chat voice-message cache for fully offline listening (q3); a thin wrapper over the shared
 * viewed-file cache (per-user keys, insertion-order cap of CHAT_AUDIO_CACHE_MAX files, no-op without `caches`).
 */
import { createViewedFileCache } from '../../../../../core/services/offline/viewed-file-cache';

export const CHAT_AUDIO_CACHE_NAME = 'chat-audio-v1';
export const CHAT_AUDIO_CACHE_MAX = 200;

const audioCache = createViewedFileCache({
  cacheName: CHAT_AUDIO_CACHE_NAME,
  keyPrefix: '/__chat-audio__',
  indexKey: 'chat_audio_cache_index_v1',
  maxEntries: CHAT_AUDIO_CACHE_MAX,
  defaultType: 'audio/webm',
});

export const putChatAudio = audioCache.put;
export const getChatAudio = audioCache.get;
export const hasChatAudio = audioCache.has;
