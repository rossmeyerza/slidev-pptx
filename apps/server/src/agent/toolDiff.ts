import { structuredPatch } from 'diff';

/** Display metadata only. Never let diff rendering prevent a valid file edit. */
export function fileChangeDiff(before: string, after: string) {
  if (before.length + after.length > 2_000_000) return { available: false, reason: 'File is too large for an inline diff.' };
  try {
    const patch = structuredPatch('before', 'after', before, after, undefined, undefined, { context: 3, timeout: 100, maxEditLength: 4000 });
    if (!patch) return { available: false, reason: 'Change is too large for an inline diff.' };
    let added = 0, removed = 0, chars = 0, count = 0, truncated = false;
    const lines: string[] = [];
    for (const hunk of patch.hunks) {
      if (!truncated) lines.push(`@@ -${hunk.oldStart},${hunk.oldLines} +${hunk.newStart},${hunk.newLines} @@`);
      for (const line of hunk.lines) {
        if (line.startsWith('+')) added++;
        if (line.startsWith('-')) removed++;
        chars += line.length;
        if (++count > 500 || chars > 100_000) truncated = true;
        if (!truncated) lines.push(line);
      }
    }
    return { available: true, added, removed, lines, truncated };
  } catch { return { available: false, reason: 'Diff preview is unavailable.' }; }
}
