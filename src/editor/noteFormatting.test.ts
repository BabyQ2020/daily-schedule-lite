import { describe, expect, it } from 'vitest';

import {
  applyNoteFormat,
  findBoldSpans,
  getActiveNoteFormats,
  normalizeSelection,
  parseNoteLine,
  splitBoldSegments,
  toggleNoteChecklistAtLine,
} from './noteFormatting';

describe('parseNoteLine 与 Markdown 兼容性', () => {
  it('识别一到三级标题、列表、待办、已完成，并保留缩进和正文', () => {
    expect(parseNoteLine('# 一级')).toMatchObject({
      kind: 'heading',
      format: 'h1',
      headingLevel: 1,
      indent: '',
      prefixLength: 2,
      body: '一级',
    });
    expect(parseNoteLine('  ## 二级')).toMatchObject({
      format: 'h2',
      headingLevel: 2,
      indent: '  ',
      prefixLength: 5,
      body: '二级',
    });
    expect(parseNoteLine('###\t三级')).toMatchObject({
      format: 'h3',
      prefixLength: 4,
      body: '三级',
    });
    expect(parseNoteLine('- 普通列表')).toMatchObject({
      kind: 'bullet',
      format: 'bullet',
      prefixLength: 2,
      body: '普通列表',
    });
    expect(parseNoteLine('\t- [ ] 待办')).toMatchObject({
      kind: 'todo',
      format: 'todo',
      indent: '\t',
      prefixLength: 7,
      body: '待办',
    });
    expect(parseNoteLine('- [X] 已完成')).toMatchObject({
      kind: 'done',
      format: 'done',
      prefixLength: 6,
      body: '已完成',
    });
  });

  it('容忍空标题、空列表、空待办及多个分隔空格', () => {
    expect(parseNoteLine('#')).toMatchObject({ kind: 'heading', format: 'h1', body: '' });
    expect(parseNoteLine('###   ')).toMatchObject({ kind: 'heading', format: 'h3', body: '' });
    expect(parseNoteLine('-')).toMatchObject({ kind: 'bullet', body: '' });
    expect(parseNoteLine('-   ')).toMatchObject({ kind: 'bullet', body: '' });
    expect(parseNoteLine('- [ ]')).toMatchObject({ kind: 'todo', body: '' });
    expect(parseNoteLine('- [x]   ')).toMatchObject({ kind: 'done', body: '' });
    expect(parseNoteLine('- [ ]  正文')).toMatchObject({ kind: 'todo', body: '正文' });
  });

  it('缺空格或非任务标记的行保持普通文本，不误格式化', () => {
    expect(parseNoteLine('#标题')).toMatchObject({ kind: 'plain', format: null, body: '#标题' });
    expect(parseNoteLine('-不是列表')).toMatchObject({
      kind: 'plain',
      format: null,
      body: '-不是列表',
    });
    // 缺少任务标记后的空格时，它是正文为 “[ ]缺空格” 的普通列表，而不是待办。
    expect(parseNoteLine('- [ ]缺空格')).toMatchObject({
      kind: 'bullet',
      format: 'bullet',
      body: '[ ]缺空格',
    });
    expect(parseNoteLine('- [y] 其他')).toMatchObject({
      kind: 'bullet',
      format: 'bullet',
      body: '[y] 其他',
    });
    expect(parseNoteLine('###四级')).toMatchObject({ kind: 'plain', format: null });
    expect(parseNoteLine('普通文字')).toMatchObject({
      kind: 'plain',
      format: null,
      prefixLength: 0,
      body: '普通文字',
    });
  });

  it('四级及以上仍是标题但不受工具栏控制，CRLF 尾随字符不算正文', () => {
    expect(parseNoteLine('#### 四级')).toMatchObject({
      kind: 'heading',
      format: null,
      headingLevel: 4,
      body: '四级',
    });
    expect(parseNoteLine('## 标题\r')).toMatchObject({ format: 'h2', body: '标题' });
    expect(parseNoteLine('\r')).toMatchObject({ kind: 'plain', format: null, body: '' });
  });
});

describe('行级格式工具栏', () => {
  it('折叠光标下依次切换标题级别、列表、待办、已完成，再次点击取消', () => {
    let result = applyNoteFormat('任务内容', { start: 0, end: 0 }, 'h1');
    expect(result).toEqual({ content: '# 任务内容', selection: { start: 2, end: 2 } });
    expect(getActiveNoteFormats(result.content, result.selection).has('h1')).toBe(true);

    result = applyNoteFormat(result.content, result.selection, 'h2');
    expect(result.content).toBe('## 任务内容');
    expect(getActiveNoteFormats(result.content, result.selection).has('h2')).toBe(true);
    expect(getActiveNoteFormats(result.content, result.selection).has('h1')).toBe(false);

    result = applyNoteFormat(result.content, result.selection, 'h3');
    expect(result.content).toBe('### 任务内容');
    result = applyNoteFormat(result.content, result.selection, 'bullet');
    expect(result.content).toBe('- 任务内容');
    result = applyNoteFormat(result.content, result.selection, 'todo');
    expect(result.content).toBe('- [ ] 任务内容');
    expect(getActiveNoteFormats(result.content, result.selection).has('todo')).toBe(true);
    expect(getActiveNoteFormats(result.content, result.selection).has('bullet')).toBe(false);
    result = applyNoteFormat(result.content, result.selection, 'done');
    expect(result.content).toBe('- [x] 任务内容');
    result = applyNoteFormat(result.content, result.selection, 'done');
    expect(result.content).toBe('任务内容');
    expect(getActiveNoteFormats(result.content, result.selection).size).toBe(0);
  });

  it('光标位于正文时切换格式不跳到行末，选区也映射到新正文', () => {
    expect(applyNoteFormat('# hello', { start: 4, end: 4 }, 'h2')).toEqual({
      content: '## hello',
      selection: { start: 5, end: 5 },
    });
    expect(applyNoteFormat('hello', { start: 2, end: 5 }, 'todo')).toEqual({
      content: '- [ ] hello',
      selection: { start: 8, end: 11 },
    });
  });

  it('空行或空内容可以插出干净的格式，空待办可直接接着输入', () => {
    expect(applyNoteFormat('', { start: 0, end: 0 }, 'h1')).toEqual({
      content: '# ',
      selection: { start: 2, end: 2 },
    });
    expect(applyNoteFormat('', { start: 0, end: 0 }, 'todo')).toEqual({
      content: '- [ ] ',
      selection: { start: 6, end: 6 },
    });
    const cleared = applyNoteFormat('- [ ] ', { start: 6, end: 6 }, 'todo');
    expect(cleared.content).toBe('');
    expect(cleared.selection).toEqual({ start: 0, end: 0 });
  });

  it('保留行首缩进，取消格式后缩进与正文原样恢复', () => {
    const applied = applyNoteFormat('  text', { start: 2, end: 2 }, 'h1');
    expect(applied.content).toBe('  # text');
    expect(applied.selection).toEqual({ start: 4, end: 4 });
    expect(applyNoteFormat(applied.content, applied.selection, 'h1').content).toBe('  text');
  });

  it('多行选区跳过空行统一格式，再次点击同格式从所有相关行取消', () => {
    const original = '第一行\n\n第二行\n第三行';
    const result = applyNoteFormat(original, { start: 0, end: original.length }, 'todo');
    expect(result.content).toBe('- [ ] 第一行\n\n- [ ] 第二行\n- [ ] 第三行');
    expect(getActiveNoteFormats(result.content, { start: 0, end: result.content.length })).toEqual(
      new Set(['todo']),
    );
    expect(
      applyNoteFormat(result.content, { start: 0, end: result.content.length }, 'todo').content,
    ).toBe(original);
  });

  it('多行混合格式时无激活项，点击后统一成目标格式而非叠加', () => {
    const content = '# 一\n- 二\n\n- [x] 三';
    expect(getActiveNoteFormats(content, { start: 0, end: content.length }).size).toBe(0);
    const result = applyNoteFormat(content, { start: 0, end: content.length }, 'h2');
    expect(result.content).toBe('## 一\n## 二\n\n## 三');
    expect(getActiveNoteFormats(result.content, { start: 0, end: result.content.length })).toEqual(
      new Set(['h2']),
    );
  });

  it('选区以换行结束时不多格式化下一行，CRLF 也原样保留', () => {
    expect(applyNoteFormat('one\ntwo', { start: 0, end: 4 }, 'h1')).toEqual({
      content: '# one\ntwo',
      selection: { start: 2, end: 6 },
    });
    const crlf = 'a\r\nb\r\n';
    expect(applyNoteFormat(crlf, { start: 0, end: crlf.length }, 'bullet').content).toBe(
      '- a\r\n- b\r\n',
    );
  });

  it('把反向、负数与越界选区规范化，不修改原输入', () => {
    expect(normalizeSelection(3, { start: 10, end: -2 })).toEqual({ start: 0, end: 3 });
    expect(normalizeSelection(3, { start: 3, end: 1 })).toEqual({ start: 1, end: 3 });
    expect(normalizeSelection(3, { start: Number.NaN, end: Number.POSITIVE_INFINITY })).toEqual({
      start: 0,
      end: 3,
    });
    expect(applyNoteFormat('abc', { start: 99, end: -10 }, 'h1').content).toBe('# abc');
  });

  it('激活态跟随真实光标所在行：同一文本内不同行不会同时激活标题', () => {
    const content = '# 标题\n正文';
    expect(getActiveNoteFormats(content, { start: 3, end: 3 }).has('h1')).toBe(true);
    expect(
      getActiveNoteFormats(content, { start: content.length, end: content.length }).has('h1'),
    ).toBe(false);
  });
});

describe('加粗工具栏与加粗标记解析', () => {
  it('折叠光标插入一对空标记，光标居中；再点一次取消且不留下星号', () => {
    const inserted = applyNoteFormat('abc', { start: 1, end: 1 }, 'bold');
    expect(inserted).toEqual({ content: 'a****bc', selection: { start: 3, end: 3 } });
    expect(getActiveNoteFormats(inserted.content, inserted.selection).has('bold')).toBe(true);
    const removed = applyNoteFormat(inserted.content, inserted.selection, 'bold');
    expect(removed.content).toBe('abc');
    expect(removed.selection).toEqual({ start: 1, end: 1 });
    expect(getActiveNoteFormats(removed.content, removed.selection).has('bold')).toBe(false);
  });

  it('光标位于已有加粗片段内部或两端时取消整段加粗，位置留在正文中', () => {
    const content = '前**重点**后';
    expect(findBoldSpans(content)).toEqual([{ start: 1, innerStart: 3, innerEnd: 5, end: 7 }]);
    expect(getActiveNoteFormats(content, { start: 4, end: 4 }).has('bold')).toBe(true);
    expect(applyNoteFormat(content, { start: 4, end: 4 }, 'bold')).toEqual({
      content: '前重点后',
      selection: { start: 2, end: 2 },
    });
    expect(applyNoteFormat(content, { start: 1, end: 1 }, 'bold')).toEqual({
      content: '前重点后',
      selection: { start: 1, end: 1 },
    });
    expect(applyNoteFormat(content, { start: 7, end: 7 }, 'bold')).toEqual({
      content: '前重点后',
      selection: { start: 3, end: 3 },
    });
    expect(getActiveNoteFormats(content, { start: 0, end: 0 }).has('bold')).toBe(false);
  });

  it('选中普通文字后包裹 **，再点取消回到原文并保持选中字样', () => {
    const result = applyNoteFormat('hello world', { start: 0, end: 5 }, 'bold');
    expect(result).toEqual({
      content: '**hello** world',
      selection: { start: 2, end: 7 },
    });
    expect(getActiveNoteFormats(result.content, result.selection).has('bold')).toBe(true);
    const restored = applyNoteFormat(result.content, result.selection, 'bold');
    expect(restored).toEqual({ content: 'hello world', selection: { start: 0, end: 5 } });
  });

  it('只选中加粗片段中一部分再点，取消选中部分并拆成两个粗体段', () => {
    const result = applyNoteFormat('**abcdef**', { start: 4, end: 6 }, 'bold');
    expect(result).toEqual({
      content: '**ab**cd**ef**',
      selection: { start: 6, end: 8 },
    });
    expect(getActiveNoteFormats(result.content, result.selection).has('bold')).toBe(false);
    expect(applyNoteFormat(result.content, result.selection, 'bold')).toEqual({
      content: '**abcdef**',
      selection: { start: 4, end: 6 },
    });
  });

  it('选区跨越普通文字与加粗文字时只改选区，并与已有粗体合并', () => {
    const mixed = '**ab**cd';
    expect(getActiveNoteFormats(mixed, { start: 3, end: 7 }).has('bold')).toBe(false);
    expect(applyNoteFormat(mixed, { start: 3, end: 7 }, 'bold')).toEqual({
      content: '**abc**d',
      selection: { start: 3, end: 5 },
    });
    expect(applyNoteFormat('**a**b**c**', { start: 0, end: 11 }, 'bold')).toEqual({
      content: '**abc**',
      selection: { start: 2, end: 5 },
    });
  });

  it('连标记一起选中整个粗体或单独选中 **** 时取消格式', () => {
    expect(applyNoteFormat('**abc**', { start: 0, end: 7 }, 'bold')).toEqual({
      content: 'abc',
      selection: { start: 0, end: 3 },
    });
    const emptyPair = 'a****b';
    expect(getActiveNoteFormats(emptyPair, { start: 1, end: 5 }).has('bold')).toBe(true);
    expect(applyNoteFormat(emptyPair, { start: 1, end: 5 }, 'bold')).toEqual({
      content: 'ab',
      selection: { start: 1, end: 1 },
    });
  });

  it('只选中加粗标记或未配对星号时不改文本，也不误报激活', () => {
    expect(applyNoteFormat('**abc**', { start: 0, end: 2 }, 'bold')).toEqual({
      content: '**abc**',
      selection: { start: 0, end: 2 },
    });
    expect(getActiveNoteFormats('**abc**', { start: 0, end: 2 }).has('bold')).toBe(false);
    expect(findBoldSpans('单个*星号与未配对**标记')).toEqual([]);
    // 不在星号内部插入新标记：单星号仍是普通文字，新插入的是一对独立空标记。
    expect(applyNoteFormat('a * b', { start: 1, end: 1 }, 'bold')).toEqual({
      content: 'a**** * b',
      selection: { start: 3, end: 3 },
    });
  });
});

describe('预览用片段与清单勾选', () => {
  it('splitBoldSegments 只拆成普通与加粗文本，原样保留尖括号和星号', () => {
    expect(splitBoldSegments('前**重点**后 **第二段** 尾巴')).toEqual([
      { text: '前', bold: false },
      { text: '重点', bold: true },
      { text: '后 ', bold: false },
      { text: '第二段', bold: true },
      { text: ' 尾巴', bold: false },
    ]);
    expect(splitBoldSegments('**<img src=x onerror=alert(1)>**')).toEqual([
      { text: '<img src=x onerror=alert(1)>', bold: true },
    ]);
    expect(splitBoldSegments('** ** 与 ****')).toEqual([
      { text: ' ', bold: true },
      { text: ' 与 ****', bold: false },
    ]);
    expect(splitBoldSegments('****')).toEqual([{ text: '****', bold: false }]);
    expect(splitBoldSegments('')).toEqual([]);
  });

  it('预览勾选只在待办与已完成之间切换指定行，保留其他行、缩进、CRLF 和加粗标记', () => {
    const content = '标题\n  - [ ] 第一项 **重点**\r\n- [X] 第二项\n正文';
    expect(toggleNoteChecklistAtLine(content, 1)).toBe(
      '标题\n  - [x] 第一项 **重点**\r\n- [X] 第二项\n正文',
    );
    expect(toggleNoteChecklistAtLine(content, 2)).toBe(
      '标题\n  - [ ] 第一项 **重点**\r\n- [ ] 第二项\n正文',
    );
    expect(toggleNoteChecklistAtLine('- [ ] ', 0)).toBe('- [x] ');
    expect(toggleNoteChecklistAtLine(content, 0)).toBeNull();
    expect(toggleNoteChecklistAtLine(content, 3)).toBeNull();
    expect(toggleNoteChecklistAtLine(content, 99)).toBeNull();
    expect(toggleNoteChecklistAtLine(content, -1)).toBeNull();
  });
});
