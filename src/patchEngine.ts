import { MAX_PATCH_TEXT_CHARS, MAX_PATCH_TOTAL_CHARS } from './limits';

export interface TextPatch {
  oldText: string;
  newText: string;
}

export interface ResolvedTextPatch extends TextPatch {
  start: number;
  end: number;
}

export interface PatchResult {
  text: string;
  patches: ResolvedTextPatch[];
}

class AmbiguousAnchorError extends Error {
  constructor(public readonly lineNumbers: number[]) {
    super('ambiguous');
    this.name = 'AmbiguousAnchorError';
  }
}

function normalizeNewlines(value: string): string {
  return value.replace(/\r\n/g, '\n');
}

function dominantNewline(source: string): string {
  const crlf = (source.match(/\r\n/g) ?? []).length;
  const lf = (source.match(/(?<!\r)\n/g) ?? []).length;
  return crlf > lf ? '\r\n' : '\n';
}

function withNewlineStyle(value: string, newline: string): string {
  return normalizeNewlines(value).replace(/\n/g, newline);
}

function lineNumberAt(source: string, offset: number): number {
  let line = 1;
  for (let i = 0; i < offset && i < source.length; i++) {
    if (source[i] === '\n') line++;
  }
  return line;
}

/** Translate an offset in LF-normalized text back to the original source. */
function normalizedOffsetToSource(source: string, normalizedOffset: number): number {
  let normalizedIndex = 0;
  for (let sourceIndex = 0; sourceIndex < source.length; sourceIndex++) {
    if (normalizedIndex === normalizedOffset) return sourceIndex;
    if (source[sourceIndex] === '\r' && source[sourceIndex + 1] === '\n') {
      sourceIndex++; // CRLF represents one normalized LF character.
    }
    normalizedIndex++;
  }
  return source.length;
}

interface AnchorMatch {
  start: number;
  end: number;
  replacementText: string;
  mode: string;
}

function findUnique(source: string, anchor: string): { start: number; end: number } | undefined {
  if (!anchor) return undefined;
  const start = source.indexOf(anchor);
  if (start < 0) return undefined;
  let next = source.indexOf(anchor, start + 1);
  if (next >= 0) {
    const lines = [lineNumberAt(source, start)];
    while (next >= 0 && lines.length < 6) {
      lines.push(lineNumberAt(source, next));
      next = source.indexOf(anchor, next + 1);
    }
    throw new AmbiguousAnchorError(lines);
  }
  return { start, end: start + anchor.length };
}

/** Decode a model's accidentally double-escaped source snippet, e.g. \"src\" -> "src". */
function decodeEscapedAnchor(value: string): string | undefined {
  const candidates = new Set<string>();
  let current = value;
  for (let depth = 0; depth < 4; depth++) {
    let next = current
      .replace(/\\+"/g, '"')
      .replace(/\\\\/g, '\\')
      .replace(/\\n/g, '\n')
      .replace(/\\r/g, '\r')
      .replace(/\\t/g, '\t');
    if (next === current && !current.includes('\\"')) {
      try {
        const wrapped = JSON.parse(`"${current.replace(/"/g, '\\"')}"`);
        if (typeof wrapped === 'string') next = wrapped;
      } catch {
        // Not a complete JSON string fragment; rely on explicit unescape rules above.
      }
    }
    if (next === current) break;
    candidates.add(next);
    current = next;
  }
  for (const candidate of candidates) {
    if (candidate !== value && candidate.trim()) return candidate;
  }
  return undefined;
}

function lineRecords(value: string): Array<{ text: string; start: number; end: number }> {
  const records: Array<{ text: string; start: number; end: number }> = [];
  let start = 0;
  for (let index = 0; index <= value.length; index++) {
    if (index === value.length || value[index] === '\n') {
      const end = index > start && value[index - 1] === '\r' ? index - 1 : index;
      records.push({ text: value.slice(start, end), start, end });
      start = index + 1;
    }
  }
  return records;
}

function kmpAllMatches(haystack: string[], needle: string[]): number[] {
  const prefix = new Array<number>(needle.length).fill(0);
  for (let index = 1, matched = 0; index < needle.length; index++) {
    while (matched > 0 && needle[index] !== needle[matched]) matched = prefix[matched - 1];
    if (needle[index] === needle[matched]) matched++;
    prefix[index] = matched;
  }
  const matches: number[] = [];
  let matched = 0;
  for (let index = 0; index < haystack.length; index++) {
    while (matched > 0 && haystack[index] !== needle[matched]) matched = prefix[matched - 1];
    if (haystack[index] === needle[matched]) matched++;
    if (matched === needle.length) {
      matches.push(index - needle.length + 1);
      matched = prefix[matched - 1];
    }
  }
  return matches;
}

/**
 * Conservative formatting recovery: match a complete contiguous line block
 * while ignoring only leading/trailing horizontal whitespace on each line.
 * Blank lines inside the block are preserved in structure; at least one non-empty line is required.
 */
function findWhitespaceEquivalent(
  source: string,
  anchor: string,
  replacement: string
): AnchorMatch | undefined {
  const anchorLines = lineRecords(normalizeNewlines(anchor));
  const sourceLines = lineRecords(source);
  if (!anchorLines.length || !anchorLines.some((line) => line.text.trim().length > 0)) {
    return undefined;
  }
  const expected = anchorLines.map((line) => line.text.trim());
  const actual = sourceLines.map((line) => line.text.trim());
  const matches = kmpAllMatches(actual, expected);
  if (matches.length === 0) return undefined;
  if (matches.length > 1) {
    throw new AmbiguousAnchorError(matches.slice(0, 6).map((idx) => idx + 1));
  }

  const matchStart = matches[0];
  const first = sourceLines[matchStart];
  const last = sourceLines[matchStart + expected.length - 1];

  // Map each non-empty anchor line's leading indentation to the matched source indentation.
  // Longest non-empty prefix matching preserves nested indentation even when lines are added/removed.
  const indentMap = new Map<string, string>();
  for (let idx = 0; idx < anchorLines.length; idx++) {
    if (!anchorLines[idx].text.trim()) continue;
    const anchorIndent = anchorLines[idx].text.match(/^[\t ]*/)?.[0] ?? '';
    const sourceIndent = sourceLines[matchStart + idx].text.match(/^[\t ]*/)?.[0] ?? '';
    if (!indentMap.has(anchorIndent)) {
      indentMap.set(anchorIndent, sourceIndent);
    }
  }
  const nonEmptyIndents = [...indentMap.entries()]
    .filter(([k]) => k.length > 0)
    .sort((a, b) => b[0].length - a[0].length);

  const replacementLines = normalizeNewlines(replacement).split('\n');
  const adjusted = replacementLines
    .map((line) => {
      if (!line.trim()) return line;
      const lineIndent = line.match(/^[\t ]*/)?.[0] ?? '';
      const exactMapped = indentMap.get(lineIndent);
      if (exactMapped !== undefined) {
        return exactMapped + line.slice(lineIndent.length);
      }
      for (const [anchorIndent, sourceIndent] of nonEmptyIndents) {
        if (lineIndent.startsWith(anchorIndent)) {
          return sourceIndent + line.slice(anchorIndent.length);
        }
      }
      return line;
    })
    .join('\n');

  return {
    start: first.start,
    end: last.end,
    replacementText: withNewlineStyle(adjusted, dominantNewline(source)),
    mode: 'line-whitespace-normalized',
  };
}

interface SourceToken {
  value: string;
  start: number;
  end: number;
}

const MULTI_CHAR_OPERATORS = [
  '>>>=',
  '===',
  '!==',
  '>>>',
  '**=',
  '??=',
  '&&=',
  '||=',
  '...',
  '=>',
  '==',
  '!=',
  '<=',
  '>=',
  '++',
  '--',
  '&&',
  '||',
  '??',
  '?.',
  '+=',
  '-=',
  '*=',
  '/=',
  '%=',
  '<<',
  '>>',
  '**',
];

/**
 * Tokenize source without retaining insignificant whitespace. Tokens themselves
 * (including comments and quoted strings) must still match byte-for-byte. This
 * recovers formatting-only differences without fuzzy-matching changed code.
 */
function sourceTokens(value: string): SourceToken[] {
  const tokens: SourceToken[] = [];
  let index = 0;
  while (index < value.length) {
    const start = index;
    const char = value[index];
    if (/\s/.test(char)) {
      index++;
      continue;
    }

    if (char === '/' && (value[index + 1] === '/' || value[index + 1] === '*')) {
      if (value[index + 1] === '/') {
        index += 2;
        while (index < value.length && value[index] !== '\n' && value[index] !== '\r') index++;
      } else {
        index += 2;
        while (index < value.length && !(value[index] === '*' && value[index + 1] === '/')) index++;
        index = Math.min(value.length, index + 2);
      }
      tokens.push({ value: value.slice(start, index), start, end: index });
      continue;
    }

    if (char === '"' || char === "'" || char === '`') {
      const quote = char;
      index++;
      while (index < value.length) {
        if (value[index] === '\\') {
          index = Math.min(value.length, index + 2);
          continue;
        }
        if (value[index] === quote) {
          index++;
          break;
        }
        index++;
      }
      tokens.push({ value: value.slice(start, index), start, end: index });
      continue;
    }

    if (/[$_\p{L}]/u.test(char)) {
      index++;
      while (index < value.length && /[$_\p{L}\p{N}]/u.test(value[index])) index++;
      tokens.push({ value: value.slice(start, index), start, end: index });
      continue;
    }

    if (/\d/.test(char)) {
      index++;
      while (index < value.length && /[\w.]/.test(value[index])) index++;
      tokens.push({ value: value.slice(start, index), start, end: index });
      continue;
    }

    const operator = MULTI_CHAR_OPERATORS.find((candidate) => value.startsWith(candidate, index));
    index += operator?.length ?? 1;
    tokens.push({ value: value.slice(start, index), start, end: index });
  }
  return tokens;
}

function findTokenEquivalent(
  source: string,
  anchor: string,
  replacement: string
): AnchorMatch | undefined {
  if (source.length > 5_000_000 || anchor.length > 200_000) return undefined;
  const sourceTokensList = sourceTokens(source);
  const anchorTokens = sourceTokens(anchor);
  if (anchorTokens.length < 2 || sourceTokensList.length < anchorTokens.length) return undefined;

  const haystack = sourceTokensList.map((t) => t.value);
  const needle = anchorTokens.map((t) => t.value);
  const matches = kmpAllMatches(haystack, needle);
  if (matches.length === 0) return undefined;
  if (matches.length > 1) {
    throw new AmbiguousAnchorError(
      matches.slice(0, 6).map((idx) => lineNumberAt(source, sourceTokensList[idx].start))
    );
  }

  const matchStart = matches[0];
  const first = sourceTokensList[matchStart];
  const last = sourceTokensList[matchStart + anchorTokens.length - 1];
  return {
    start: first.start,
    end: last.end,
    replacementText: withNewlineStyle(replacement, dominantNewline(source)),
    mode: 'token-whitespace-normalized',
  };
}

function closestSourceContext(source: string, anchor: string): string[] {
  const anchorTokens = sourceTokens(anchor).map((token) => token.value);
  if (!anchorTokens.length) return [];
  const anchorSet = new Set(anchorTokens);
  const lines = lineRecords(source);
  const scored = lines
    .map((line, index) => {
      const tokens = sourceTokens(line.text).map((token) => token.value);
      let common = 0;
      while (
        common < Math.min(tokens.length, anchorTokens.length) &&
        tokens[common] === anchorTokens[common]
      ) {
        common++;
      }
      const overlap = tokens.filter(
        (token) =>
          anchorSet.has(token) ||
          anchorTokens.some((a) => token.startsWith(a) || a.startsWith(token))
      ).length;
      return { index, line: line.text.trim(), score: common * 3 + overlap };
    })
    .filter((item) => item.line && item.score > 0)
    .sort((a, b) => b.score - a.score || a.index - b.index)
    .slice(0, 3);
  return scored.map((item) => `${item.index + 1}: ${item.line.slice(0, 220)}`);
}

function resolveAnchor(source: string, oldText: string, newText: string): AnchorMatch | undefined {
  const exact = findUnique(source, oldText);
  if (exact) return { ...exact, replacementText: newText, mode: 'exact' };

  const normalizedSource = normalizeNewlines(source);
  const normalizedAnchor = normalizeNewlines(oldText);
  const normalized = findUnique(normalizedSource, normalizedAnchor);
  if (normalized) {
    return {
      start: normalizedOffsetToSource(source, normalized.start),
      end: normalizedOffsetToSource(source, normalized.end),
      replacementText: withNewlineStyle(newText, dominantNewline(source)),
      mode: 'line-ending-normalized',
    };
  }

  const decoded = decodeEscapedAnchor(oldText);
  if (decoded) {
    const escaped = findUnique(source, decoded);
    if (escaped) return { ...escaped, replacementText: newText, mode: 'json-escape-normalized' };

    const escapedNormalized = findUnique(normalizedSource, normalizeNewlines(decoded));
    if (escapedNormalized) {
      return {
        start: normalizedOffsetToSource(source, escapedNormalized.start),
        end: normalizedOffsetToSource(source, escapedNormalized.end),
        replacementText: withNewlineStyle(newText, dominantNewline(source)),
        mode: 'json-escape-and-line-ending-normalized',
      };
    }
  }

  const whitespace = findWhitespaceEquivalent(source, oldText, newText);
  if (whitespace) return whitespace;

  const tokenEquivalent = findTokenEquivalent(source, oldText, newText);
  if (tokenEquivalent) return tokenEquivalent;

  if (decoded) {
    const decodedWhitespace = findWhitespaceEquivalent(source, decoded, newText);
    if (decodedWhitespace) {
      return { ...decodedWhitespace, mode: 'json-escape-and-whitespace-normalized' };
    }
    const decodedTokens = findTokenEquivalent(source, decoded, newText);
    if (decodedTokens) {
      return { ...decodedTokens, mode: 'json-escape-and-token-whitespace-normalized' };
    }
  }

  return undefined;
}

/**
 * Resolve exact, unique text anchors against one immutable source snapshot.
 * Only exact, line-ending, JSON-escape, complete-line whitespace, and unique
 * token-preserving whitespace recovery are allowed. Ambiguous anchors are rejected.
 */
export function applyExactTextPatches(source: string, changes: TextPatch[]): PatchResult {
  if (!Array.isArray(changes) || changes.length === 0) {
    throw new Error('At least one targeted edit is required.');
  }
  if (changes.length > 20) {
    throw new Error('A single edit request may contain at most 20 targeted changes.');
  }

  const resolved: ResolvedTextPatch[] = [];
  let totalPatchChars = 0;
  for (let index = 0; index < changes.length; index++) {
    const change = changes[index];
    if (
      !change ||
      typeof change.oldText !== 'string' ||
      typeof change.newText !== 'string' ||
      change.oldText.length === 0
    ) {
      throw new Error(
        `Edit ${index + 1} must include non-empty oldText and string newText values.`
      );
    }
    if (change.oldText === change.newText) {
      throw new Error(`Edit ${index + 1} does not change any text.`);
    }
    if (change.oldText.includes('\0') || change.newText.includes('\0')) {
      throw new Error(`Edit ${index + 1} contains a null byte.`);
    }
    if (
      change.oldText.length > MAX_PATCH_TEXT_CHARS ||
      change.newText.length > MAX_PATCH_TEXT_CHARS
    ) {
      throw new Error(
        `Edit ${index + 1} exceeds the ${MAX_PATCH_TEXT_CHARS.toLocaleString()}-character per-field limit.`
      );
    }
    totalPatchChars += change.oldText.length + change.newText.length;
    if (totalPatchChars > MAX_PATCH_TOTAL_CHARS) {
      throw new Error(
        `Combined patch payload exceeds ${MAX_PATCH_TOTAL_CHARS.toLocaleString()} characters. Split the changes into separate tool calls.`
      );
    }

    let match: AnchorMatch | undefined;
    try {
      match = resolveAnchor(source, change.oldText, change.newText);
    } catch (error) {
      if (error instanceof AmbiguousAnchorError) {
        const where = error.lineNumbers.length
          ? ` (matched near lines ${error.lineNumbers.join(', ')})`
          : '';
        throw new Error(
          `Edit ${index + 1} is ambiguous${where}. Include more surrounding source context so the anchor matches exactly once.`
        );
      }
      if (error instanceof Error && error.message === 'ambiguous') {
        throw new Error(
          `Edit ${index + 1} is ambiguous. Include more surrounding source context so the anchor matches exactly once.`
        );
      }
      throw error;
    }
    if (!match) {
      const firstLine = change.oldText.split(/\r?\n/, 1)[0].trim().slice(0, 100);
      const nearby = closestSourceContext(source, change.oldText);
      const contextHint = nearby.length
        ? ` Closest current source lines (line number: text):\n${nearby.join('\n')}`
        : '';
      throw new Error(
        `Edit ${index + 1} could not be matched in the current file snapshot. Anchor preview: ${JSON.stringify(firstLine)}. Formatting-only whitespace differences are recovered automatically, but changed source tokens are never guessed. Reread the latest file and build a fresh anchor from its exact contents.${contextHint}`
      );
    }

    resolved.push({
      ...change,
      newText: match.replacementText,
      start: match.start,
      end: match.end,
    });
  }

  const ordered = [...resolved].sort((a, b) => a.start - b.start);
  for (let index = 1; index < ordered.length; index++) {
    if (ordered[index].start < ordered[index - 1].end) {
      throw new Error(
        'Two proposed edits overlap. Combine them into one targeted edit or adjust their anchors.'
      );
    }
  }

  let text = source;
  for (const patch of [...ordered].reverse()) {
    text = text.slice(0, patch.start) + patch.newText + text.slice(patch.end);
  }

  return { text, patches: ordered };
}

export function createPatchPreview(
  patches: ResolvedTextPatch[],
  maxChars = 12_000
): {
  oldPreview: string;
  newPreview: string;
} {
  const format = (kind: 'oldText' | 'newText') => {
    let output = '';
    for (let index = 0; index < patches.length; index++) {
      const block = `// Change ${index + 1} of ${patches.length}\n${patches[index][kind]}\n\n`;
      if (output.length + block.length > maxChars) {
        output +=
          '\n[Preview truncated. The full targeted changes will be applied after approval.]';
        break;
      }
      output += block;
    }
    return output.trim();
  };
  return { oldPreview: format('oldText'), newPreview: format('newText') };
}

/**
 * Generate a contextual unified diff (`@@ -oldStart,oldCount +newStart,newCount @@`)
 * directly from resolved patches against the original source snapshot.
 */
export function createFileUnifiedDiff(
  originalText: string,
  patches: ResolvedTextPatch[],
  contextLines = 3,
  maxLines = 240
): string {
  if (!patches.length) return '';
  if (!originalText && patches.length === 1 && patches[0].start === 0 && patches[0].end === 0) {
    const normalizedAdded = normalizeNewlines(patches[0].newText);
    const added = normalizedAdded.split('\n');
    if (normalizedAdded.endsWith('\n') && added.length > 1) added.pop();
    const visible = added.slice(0, maxLines).map((line) => `+ ${line}`);
    if (added.length > maxLines) visible.push('… diff preview truncated …');
    return `@@ -0,0 +1,${added.length} @@\n${visible.join('\n')}`;
  }

  const normalizedSource = normalizeNewlines(originalText);
  const sourceLines = normalizedSource.split('\n');
  if (normalizedSource.endsWith('\n') && sourceLines.length > 1) {
    sourceLines.pop();
  }

  interface LinePatch {
    startLine: number; // 0-based inclusive
    endLine: number; // 0-based exclusive
    oldLines: string[];
    newLines: string[];
  }

  // Group patches that touch the same source line(s) so inline edits on one line never duplicate lines.
  const lineGroups: Array<{
    startLine: number;
    endLine: number;
    lineStartOffset: number;
    lineEndOffset: number;
    patches: ResolvedTextPatch[];
  }> = [];

  for (const patch of patches) {
    const prefix = originalText.slice(0, patch.start);
    const startLine = normalizeNewlines(prefix).split('\n').length - 1;
    const prevLf = prefix.lastIndexOf('\n');
    const lineStartOffset = prevLf >= 0 ? prevLf + 1 : 0;

    const upToEnd = originalText.slice(0, patch.end);
    const endLine = normalizeNewlines(upToEnd).split('\n').length;
    const nextLf = originalText.indexOf('\n', patch.end);
    const rawEnd = nextLf >= 0 ? nextLf : originalText.length;
    const lineEndOffset = rawEnd > 0 && originalText[rawEnd - 1] === '\r' ? rawEnd - 1 : rawEnd;

    const prev = lineGroups[lineGroups.length - 1];
    if (prev && startLine < prev.endLine) {
      prev.endLine = Math.max(prev.endLine, endLine);
      prev.lineEndOffset = Math.max(prev.lineEndOffset, lineEndOffset);
      prev.patches.push(patch);
    } else {
      lineGroups.push({
        startLine,
        endLine,
        lineStartOffset,
        lineEndOffset,
        patches: [patch],
      });
    }
  }

  const linePatches: LinePatch[] = lineGroups.map((group) => {
    const oldSpan = originalText.slice(group.lineStartOffset, group.lineEndOffset);
    let newSpan = oldSpan;
    for (const patch of [...group.patches].sort((a, b) => b.start - a.start)) {
      const relStart = patch.start - group.lineStartOffset;
      const relEnd = patch.end - group.lineStartOffset;
      newSpan = newSpan.slice(0, relStart) + patch.newText + newSpan.slice(relEnd);
    }
    return {
      startLine: group.startLine,
      endLine: group.endLine,
      oldLines: normalizeNewlines(oldSpan).split('\n'),
      newLines: normalizeNewlines(newSpan).split('\n'),
    };
  });

  // Group patches whose context windows overlap into combined unified diff hunks.
  const hunks: LinePatch[][] = [];
  for (const patch of linePatches) {
    const prevGroup = hunks[hunks.length - 1];
    if (
      prevGroup &&
      patch.startLine - contextLines <= prevGroup[prevGroup.length - 1].endLine + contextLines
    ) {
      prevGroup.push(patch);
    } else {
      hunks.push([patch]);
    }
  }

  const output: string[] = [];
  let lineDelta = 0;

  for (const group of hunks) {
    const ctxStart = Math.max(0, group[0].startLine - contextLines);
    const ctxEnd = Math.min(sourceLines.length, group[group.length - 1].endLine + contextLines);

    const hunkBody: string[] = [];
    let cursor = ctxStart;
    let oldCount = 0;
    let newCount = 0;

    for (const p of group) {
      while (cursor < p.startLine) {
        hunkBody.push(`  ${sourceLines[cursor]}`);
        oldCount++;
        newCount++;
        cursor++;
      }

      // Compute compact line diff within the changed block using LCS when small.
      const a = p.oldLines;
      const b = p.newLines;
      if (a.length * b.length <= 40_000) {
        const dp: number[][] = Array.from({ length: a.length + 1 }, () =>
          Array(b.length + 1).fill(0)
        );
        for (let i = a.length - 1; i >= 0; i--) {
          for (let j = b.length - 1; j >= 0; j--) {
            dp[i][j] = a[i] === b[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
          }
        }
        let i = 0;
        let j = 0;
        while (i < a.length || j < b.length) {
          if (i < a.length && j < b.length && a[i] === b[j]) {
            hunkBody.push(`  ${a[i++]}`);
            j++;
            oldCount++;
            newCount++;
          } else if (j < b.length && (i === a.length || dp[i][j + 1] >= dp[i + 1][j])) {
            hunkBody.push(`+ ${b[j++]}`);
            newCount++;
          } else {
            hunkBody.push(`- ${a[i++]}`);
            oldCount++;
          }
        }
      } else {
        for (const line of a) {
          hunkBody.push(`- ${line}`);
          oldCount++;
        }
        for (const line of b) {
          hunkBody.push(`+ ${line}`);
          newCount++;
        }
      }
      cursor = p.endLine;
    }

    while (cursor < ctxEnd) {
      hunkBody.push(`  ${sourceLines[cursor]}`);
      oldCount++;
      newCount++;
      cursor++;
    }

    const oldStart = ctxStart + 1;
    const newStart = ctxStart + 1 + lineDelta;
    lineDelta += newCount - oldCount;

    output.push(`@@ -${oldStart},${oldCount} +${newStart},${newCount} @@`);
    output.push(...hunkBody);
    if (output.length >= maxLines) {
      output.length = maxLines;
      output.push('… diff preview truncated …');
      break;
    }
  }

  return output.join('\n');
}
