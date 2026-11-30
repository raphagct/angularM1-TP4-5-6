/** One line of synced lyrics: `time` in seconds, `text` empty for an instrumental break. */
export interface LyricLine {
  time: number;
  text: string;
}

const TIMESTAMP = /\[(\d{1,3}):(\d{2})(?:[.:](\d{1,3}))?\]/g;
/** "Enhanced LRC" word timings such as <00:12.34>, not used here. */
const WORD_TIMESTAMP = /<\d{1,3}:\d{2}(?:[.:]\d{1,3})?>/g;

/** True if the text contains at least one [mm:ss] or [mm:ss.xx] timestamp. */
export function hasTimestamps(text: string | null | undefined): boolean {
  return /\[\d{1,3}:\d{2}(?:[.:]\d{1,3})?\]/.test(text ?? '');
}

/**
 * Parses LRC lyrics ("[01:23.45] text") into lines sorted by time.
 * A line may carry several timestamps (a repeated chorus); [offset:±ms]
 * shifts every line (a positive offset shows the lyrics sooner).
 */
export function parseLrc(lrc: string | null | undefined): LyricLine[] {
  if (!lrc) return [];
  const offsetMatch = /^\s*\[offset:\s*([+-]?\d+)\s*\]/im.exec(lrc);
  const offset = offsetMatch ? Number(offsetMatch[1]) / 1000 : 0;

  const lines: LyricLine[] = [];
  for (const raw of lrc.split(/\r?\n/)) {
    const times: number[] = [];
    let rest = raw.trim();
    // The timestamps are at the start of the line: read them one by one.
    for (let match = /^\[(\d{1,3}):(\d{2})(?:[.:](\d{1,3}))?\]/.exec(rest); match; match = /^\[(\d{1,3}):(\d{2})(?:[.:](\d{1,3}))?\]/.exec(rest)) {
      const fraction = match[3] ? Number(match[3]) / 10 ** match[3].length : 0;
      times.push(Number(match[1]) * 60 + Number(match[2]) + fraction);
      rest = rest.slice(match[0].length).trimStart();
    }
    if (!times.length) continue;
    const text = rest.replace(WORD_TIMESTAMP, '').replace(TIMESTAMP, '').replace(/\s{2,}/g, ' ').trim();
    for (const time of times) lines.push({ time: Math.max(0, time - offset), text });
  }

  // A stable sort keeps the file order for two lines at the same time.
  return lines.sort((a, b) => a.time - b.time);
}

/** Index of the line being sung at `time` (the last one started), or -1 before the first line. */
export function activeLineIndex(lines: LyricLine[], time: number): number {
  let low = 0;
  let high = lines.length - 1;
  let found = -1;
  while (low <= high) {
    const middle = (low + high) >> 1;
    if (lines[middle].time <= time) {
      found = middle;
      low = middle + 1;
    } else {
      high = middle - 1;
    }
  }
  return found;
}
