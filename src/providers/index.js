/**
 * Lyric provider registry barrel.
 *
 * Each provider lives in its own module under `src/providers/`, sharing common
 * query-building and syllable-conversion helpers in `src/providers/karaoke.js`.
 */

import { lrclib } from './lrclib.js';
import { netease } from './netease.js';
import { qq, qqSongKey } from './qq.js';
import { kugou } from './kugou.js';
import { qishui } from './qishui.js';
import {
  buildSearchQueries,
  plainToEstimatedLrc,
  yrcToLrc,
  krcToLrc,
  decodeKrcBase64,
  qishuiRichToLrc,
} from './karaoke.js';

export {
  lrclib,
  netease,
  qq,
  qqSongKey,
  kugou,
  qishui,
  buildSearchQueries,
  plainToEstimatedLrc,
  yrcToLrc,
  krcToLrc,
  decodeKrcBase64,
  qishuiRichToLrc,
};

export const PROVIDERS = [lrclib, netease, qq, kugou, qishui];
export default PROVIDERS;
