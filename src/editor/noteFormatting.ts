/**
 * 笔记轻量排版的纯文本核心。
 *
 * 存储仍然是 Markdown 纯文本；本模块只负责「根据当前文本和选区计算下一次文本」，
 * 不依赖 React、DOM 或数据库，因此工具栏、预览和撤销历史共享同一套规则。
 *
 * 行级格式（标题 / 无序列表 / 待办 / 已完成）作用于整行；加粗作用于行内选区。
 * 所有区间都是 TextArea 使用的 UTF-16 偏移，结束位置不包含在选区内。
 */

export type NoteLineFormat = 'h1' | 'h2' | 'h3' | 'bullet' | 'todo' | 'done';
export type NoteFormat = NoteLineFormat | 'bold';

export interface TextSelection {
  start: number;
  end: number;
}

export interface NoteFormatResult {
  content: string;
  selection: TextSelection;
}

export interface NoteLineInfo {
  kind: 'plain' | 'heading' | 'bullet' | 'todo' | 'done';
  /** 工具栏支持的标题级别或列表种类；H4–H6 属于标题，但不是工具栏格式。 */
  format: NoteLineFormat | null;
  headingLevel: number;
  indent: string;
  /** 从行首到正文前的字符数（包含缩进与标记）。 */
  prefixLength: number;
  body: string;
}

export interface BoldSpan {
  /** 开头 `**` 的位置。 */
  start: number;
  innerStart: number;
  innerEnd: number;
  /** 结尾 `**` 之后的位置。 */
  end: number;
}

export interface BoldSegment {
  text: string;
  bold: boolean;
}

const LINE_MARKERS: Record<NoteLineFormat, string> = {
  h1: '# ',
  h2: '## ',
  h3: '### ',
  bullet: '- ',
  todo: '- [ ] ',
  done: '- [x] ',
};

const HEADING_FORMATS: Record<number, NoteLineFormat | undefined> = {
  1: 'h1',
  2: 'h2',
  3: 'h3',
};

const BOLD_PATTERN = /\*\*((?:(?!\*\*).)+)\*\*/g;

/**
 * 解析单行文本（不包含换行符）。
 *
 * 容忍行首缩进，也容忍标记后的多个空格/制表符；再次应用格式时会规范成
 * 「一个标记 + 一个空格 + 正文」。标记优先于普通文本，任务优先于普通列表。
 */
export function parseNoteLine(line: string): NoteLineInfo {
  const text = line.endsWith('\r') ? line.slice(0, -1) : line;
  const indent = /^[ \t]*/.exec(text)?.[0] ?? '';
  const rest = text.slice(indent.length);
  const plain = (): NoteLineInfo => ({
    kind: 'plain',
    format: null,
    headingLevel: 0,
    indent,
    prefixLength: indent.length,
    body: rest,
  });

  const heading = /^(#{1,6})(?:[ \t]+(.*)|[ \t]*)$/.exec(rest);
  if (heading?.[1]) {
    const headingLevel = heading[1].length;
    const body = heading[2] ?? '';
    return {
      kind: 'heading',
      format: HEADING_FORMATS[headingLevel] ?? null,
      headingLevel,
      indent,
      prefixLength: text.length - body.length,
      body,
    };
  }

  const taskLine = /^-[ \t]+\[([ xX])\](?:[ \t]+(.*))?$/.exec(rest);
  if (taskLine) {
    const body = taskLine[2] ?? '';
    return {
      kind: taskLine[1] === ' ' ? 'todo' : 'done',
      format: taskLine[1] === ' ' ? 'todo' : 'done',
      headingLevel: 0,
      indent,
      prefixLength: text.length - body.length,
      body,
    };
  }

  const bullet = /^-(?:[ \t]+(.*))?$/.exec(rest);
  if (bullet) {
    const body = bullet[1] ?? '';
    return {
      kind: 'bullet',
      format: 'bullet',
      headingLevel: 0,
      indent,
      prefixLength: text.length - body.length,
      body,
    };
  }

  return plain();
}

interface LineSlice {
  raw: string;
  text: string;
  start: number;
  /** 正文结束（即 `\r`/`\n` 前）的绝对位置。 */
  contentEnd: number;
  /** 下一行开始的位置，包含本行换行符。 */
  nextStart: number;
}

function sliceLines(content: string): LineSlice[] {
  const lines: LineSlice[] = [];
  let start = 0;
  for (;;) {
    const newline = content.indexOf('\n', start);
    const rawEnd = newline === -1 ? content.length : newline;
    const hasCarriageReturn = rawEnd > start && content[rawEnd - 1] === '\r';
    const contentEnd = hasCarriageReturn ? rawEnd - 1 : rawEnd;
    lines.push({
      raw: content.slice(start, rawEnd),
      text: content.slice(start, contentEnd),
      start,
      contentEnd,
      nextStart: newline === -1 ? content.length : newline + 1,
    });
    if (newline === -1) break;
    start = newline + 1;
  }
  return lines;
}

function lineIndexAt(lines: readonly LineSlice[], offset: number): number {
  let found = 0;
  for (let index = 1; index < lines.length; index += 1) {
    const line = lines[index];
    if (line && line.start <= offset) found = index;
    else break;
  }
  return found;
}

/** 把外部传入的选区限制到当前文本内，并保证 start <= end。 */
export function normalizeSelection(contentLength: number, selection: TextSelection): TextSelection {
  const clamp = (value: number) => {
    const numeric = Number.isNaN(value) ? 0 : value;
    return Math.min(Math.max(numeric, 0), contentLength);
  };
  const start = clamp(selection.start);
  const end = clamp(selection.end);
  return start <= end ? { start, end } : { start: end, end: start };
}

interface LineRange {
  lines: LineSlice[];
  first: number;
  last: number;
}

function selectedLineRange(content: string, selection: TextSelection): LineRange {
  const lines = sliceLines(content);
  const first = lineIndexAt(lines, selection.start);
  // 非折叠选区若以换行结尾，结尾位置指向下一行行首；换行属于上一行，
  // 所以用 end - 1 选最后一行，避免多格式化下一行。
  const last = selection.end > selection.start ? lineIndexAt(lines, selection.end - 1) : first;
  return { lines, first, last };
}

function relevantLineIndices(lines: readonly LineSlice[], first: number, last: number): number[] {
  const all: number[] = [];
  for (let index = first; index <= last; index += 1) all.push(index);
  if (all.length === 1) return all;
  const nonBlank = all.filter((index) => (lines[index]?.text.trim() ?? '') !== '');
  // 多行选择里的空行是段落分隔，不加标题/列表壳子；若全部为空则仍可对空行操作。
  return nonBlank.length > 0 ? nonBlank : all;
}

function formatLine(text: string, target: NoteLineFormat, remove: boolean): string {
  const parsed = parseNoteLine(text);
  if (remove) return `${parsed.indent}${parsed.body}`;
  const marker = LINE_MARKERS[target];
  // 单行空白没有需要保留的缩进；输出干净的标记 + 空格，让光标可以继续输入。
  if (text.trim() === '') return marker;
  return `${parsed.indent}${marker}${parsed.body}`;
}

function mapAfterLineEdit(
  lines: readonly LineSlice[],
  nextLineTexts: readonly string[],
  position: number,
  usePreviousLineForBoundary: boolean,
): number {
  const index = lineIndexAt(
    lines,
    usePreviousLineForBoundary ? Math.max(0, position - 1) : position,
  );
  const line = lines[index];
  if (!line) return position;
  let deltaBefore = 0;
  for (let i = 0; i < index; i += 1) {
    deltaBefore += (nextLineTexts[i]?.length ?? 0) - (lines[i]?.text.length ?? 0);
  }
  const before = parseNoteLine(line.text);
  const after = parseNoteLine(nextLineTexts[index] ?? line.text);
  const local = position - line.start;
  const newStart = line.start + deltaBefore;
  // 位于缩进或旧标记内部的边界放到新正文起点（即新标记之后）；正文内部的
  // 边界与旧正文起点保持相同偏移，光标和选中文字不会跳到末尾。
  if (local <= before.prefixLength) return newStart + after.prefixLength;
  return newStart + after.prefixLength + (local - before.prefixLength);
}

function applyLineFormat(
  content: string,
  normalized: TextSelection,
  target: NoteLineFormat,
): NoteFormatResult {
  const { lines, first, last } = selectedLineRange(content, normalized);
  const relevant = relevantLineIndices(lines, first, last);
  const parsed = lines.map((line) => parseNoteLine(line.text));
  const allTarget =
    relevant.length > 0 && relevant.every((index) => parsed[index]?.format === target);
  const nextLineTexts = lines.map((line, index) =>
    relevant.includes(index) ? formatLine(line.text, target, allTarget) : line.text,
  );
  let nextContent = '';
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    if (!line) continue;
    nextContent += nextLineTexts[index] ?? '';
    nextContent += content.slice(line.contentEnd, line.nextStart);
  }
  const collapsed = normalized.start === normalized.end;
  const nextStart = mapAfterLineEdit(lines, nextLineTexts, normalized.start, false);
  const nextEnd = collapsed
    ? nextStart
    : mapAfterLineEdit(lines, nextLineTexts, normalized.end, true);
  return {
    content: nextContent,
    selection: collapseSelection(nextStart, nextEnd),
  };
}

function collapseSelection(start: number, end: number): TextSelection {
  return start <= end ? { start, end } : { start: end, end: start };
}

/** 列出单行中成对的非空 `**加粗**`。单个星号、未配对星号都按普通文本处理。 */
export function findBoldSpans(text: string): BoldSpan[] {
  const spans: BoldSpan[] = [];
  const pattern = new RegExp(BOLD_PATTERN.source, 'g');
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(text)) !== null) {
    const inner = match[1] ?? '';
    const innerStart = match.index + 2;
    const innerEnd = innerStart + inner.length;
    spans.push({ start: match.index, innerStart, innerEnd, end: innerEnd + 2 });
  }
  return spans;
}

interface BoldModel {
  plain: string;
  mask: boolean[];
  /** plain 中每个 UTF-16 单元在原文里的位置。 */
  source: number[];
}

function createBoldModel(text: string, spans: readonly BoldSpan[]): BoldModel {
  const plain: string[] = [];
  const mask: boolean[] = [];
  const source: number[] = [];
  let cursor = 0;
  const append = (chunk: string, base: number, bold: boolean) => {
    for (let i = 0; i < chunk.length; i += 1) {
      plain.push(chunk[i] ?? '');
      mask.push(bold);
      source.push(base + i);
    }
  };
  for (const span of spans) {
    append(text.slice(cursor, span.start), cursor, false);
    append(text.slice(span.innerStart, span.innerEnd), span.innerStart, true);
    cursor = span.end;
  }
  append(text.slice(cursor), cursor, false);
  return { plain: plain.join(''), mask, source };
}

function rebuildBold(
  plain: string,
  mask: readonly boolean[],
): { text: string; positions: number[] } {
  let text = '';
  const positions: number[] = [];
  let index = 0;
  while (index < plain.length) {
    const bold = mask[index] === true;
    const runStart = index;
    while (index < plain.length && (mask[index] === true) === bold) index += 1;
    if (bold) text += '**';
    const outputStart = text.length;
    for (let offset = runStart; offset < index; offset += 1)
      positions[offset] = outputStart + offset - runStart;
    text += plain.slice(runStart, index);
    if (bold) text += '**';
  }
  return { text, positions };
}

function emptyBoldPairAtCaret(text: string, caret: number): { start: number; end: number } | null {
  const start = caret - 2;
  if (start < 0 || text.slice(start, start + 4) !== '****') return null;
  if (start > 0 && text[start - 1] === '*') return null;
  if (start + 4 < text.length && text[start + 4] === '*') return null;
  return { start, end: start + 4 };
}

function applyBold(content: string, normalized: TextSelection): NoteFormatResult {
  const collapsed = normalized.start === normalized.end;

  if (collapsed) {
    const caret = normalized.start;
    const empty = emptyBoldPairAtCaret(content, caret);
    if (empty) {
      const next = content.slice(0, empty.start) + content.slice(empty.end);
      return { content: next, selection: { start: empty.start, end: empty.start } };
    }

    const spans = findBoldSpans(content);
    const span = spans.find((item) => caret >= item.start && caret <= item.end);
    if (span) {
      const innerLength = span.innerEnd - span.innerStart;
      const relative = Math.min(Math.max(caret - span.innerStart, 0), innerLength);
      const next =
        content.slice(0, span.start) +
        content.slice(span.innerStart, span.innerEnd) +
        content.slice(span.end);
      return {
        content: next,
        selection: { start: span.start + relative, end: span.start + relative },
      };
    }

    const next = `${content.slice(0, caret)}****${content.slice(caret)}`;
    return { content: next, selection: { start: caret + 2, end: caret + 2 } };
  }

  // 精确选中一个空标记时，同样视为取消它，避免把它包进新的加粗里。
  if (content.slice(normalized.start, normalized.end) === '****') {
    const next = content.slice(0, normalized.start) + content.slice(normalized.end);
    return { content: next, selection: { start: normalized.start, end: normalized.start } };
  }

  const spans = findBoldSpans(content);
  const model = createBoldModel(content, spans);
  const selectedIndices: number[] = [];
  for (let index = 0; index < model.source.length; index += 1) {
    const source = model.source[index];
    if (source !== undefined && source >= normalized.start && source < normalized.end) {
      selectedIndices.push(index);
    }
  }
  if (selectedIndices.length === 0) return { content, selection: normalized };

  const allBold = selectedIndices.every((index) => model.mask[index] === true);
  const nextMask = [...model.mask];
  for (const index of selectedIndices) nextMask[index] = !allBold;
  const rebuilt = rebuildBold(model.plain, nextMask);
  const firstIndex = selectedIndices[0];
  const lastIndex = selectedIndices[selectedIndices.length - 1];
  const firstPosition = firstIndex === undefined ? undefined : rebuilt.positions[firstIndex];
  const lastPosition = lastIndex === undefined ? undefined : rebuilt.positions[lastIndex];
  if (firstPosition === undefined || lastPosition === undefined) {
    return { content, selection: normalized };
  }
  return {
    content: rebuilt.text,
    selection: { start: firstPosition, end: lastPosition + 1 },
  };
}

/** 应用一次工具栏格式；输入不变时返回原值引用可让调用方跳过撤销入栈。 */
export function applyNoteFormat(
  content: string,
  selection: TextSelection,
  format: NoteFormat,
): NoteFormatResult {
  const normalized = normalizeSelection(content.length, selection);
  return format === 'bold'
    ? applyBold(content, normalized)
    : applyLineFormat(content, normalized, format);
}

/**
 * 根据真实文本与选区计算哪些按钮应处于激活态。
 * 多行时仅当所有参与的非空行都已是该格式才算激活（混合状态再次点击会统一应用）。
 */
export function getActiveNoteFormats(content: string, selection: TextSelection): Set<NoteFormat> {
  const normalized = normalizeSelection(content.length, selection);
  const active = new Set<NoteFormat>();
  const { lines, first, last } = selectedLineRange(content, normalized);
  const relevant = relevantLineIndices(lines, first, last);
  for (const format of ['h1', 'h2', 'h3', 'bullet', 'todo', 'done'] as const) {
    if (
      relevant.length > 0 &&
      relevant.every((index) => {
        const line = lines[index];
        return line ? parseNoteLine(line.text).format === format : false;
      })
    ) {
      active.add(format);
    }
  }

  const collapsed = normalized.start === normalized.end;
  if (collapsed) {
    const caret = normalized.start;
    if (emptyBoldPairAtCaret(content, caret)) active.add('bold');
    else if (findBoldSpans(content).some((span) => caret >= span.start && caret <= span.end)) {
      active.add('bold');
    }
  } else if (content.slice(normalized.start, normalized.end) === '****') {
    active.add('bold');
  } else {
    const model = createBoldModel(content, findBoldSpans(content));
    const chosen = model.source
      .map((source, index) => ({ source, index }))
      .filter(({ source }) => source >= normalized.start && source < normalized.end);
    if (chosen.length > 0 && chosen.every(({ index }) => model.mask[index] === true)) {
      active.add('bold');
    }
  }

  return active;
}

/**
 * 在预览中勾选/取消一个待办行。只改方括号里的字符并保留其余文字、缩进和换行；
 * 行不存在或不是任务行时返回 null，调用方不会写入数据库。
 */
export function toggleNoteChecklistAtLine(content: string, lineIndex: number): string | null {
  const lines = content.split('\n');
  const raw = lines[lineIndex];
  if (raw === undefined) return null;
  const carriageReturn = raw.endsWith('\r');
  const parsed = parseNoteLine(carriageReturn ? raw.slice(0, -1) : raw);
  if (parsed.kind !== 'todo' && parsed.kind !== 'done') return null;
  const marker = parsed.kind === 'todo' ? '- [x] ' : '- [ ] ';
  lines[lineIndex] = `${parsed.indent}${marker}${parsed.body}${carriageReturn ? '\r' : ''}`;
  return lines.join('\n');
}

/**
 * 把一行正文拆成普通文本和加粗片段，供预览按 React 文本节点安全渲染。
 * 只把 `**非空内容**` 识别为加粗，单个星号保持原样。
 */
export function splitBoldSegments(text: string): BoldSegment[] {
  const spans = findBoldSpans(text);
  if (spans.length === 0) return text ? [{ text, bold: false }] : [];
  const segments: BoldSegment[] = [];
  let cursor = 0;
  for (const span of spans) {
    if (span.start > cursor) segments.push({ text: text.slice(cursor, span.start), bold: false });
    segments.push({ text: text.slice(span.innerStart, span.innerEnd), bold: true });
    cursor = span.end;
  }
  if (cursor < text.length) segments.push({ text: text.slice(cursor), bold: false });
  return segments;
}
