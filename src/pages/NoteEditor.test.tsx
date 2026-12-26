import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it } from 'vitest';

import { createNote, getNote } from '@/services/notes';
import { renderApp, resetAppDatabase } from '@/test/app';

import { NoteMarkdown } from './NoteEditor';

beforeEach(async () => {
  await resetAppDatabase();
});

async function openEditor(content: string, title = '排版测试笔记') {
  const note = await createNote({ title, content });
  renderApp(`/notes/${note.id}`);
  const textarea = (await screen.findByLabelText('笔记正文')) as HTMLTextAreaElement;
  const toolbar = screen.getByRole('toolbar', { name: '笔记排版工具栏' });
  return { note, textarea, toolbar };
}

/**
 * 模拟用户在 TextArea 内建立真实选区（React 的 onSelect 由 select 事件驱动）。
 * antd TextArea 的聚焦会异步更新内部焦点样式；先等这次渲染落定，再设置选区。
 * 否则测试里的同步 focus + setSelectionRange 会被紧随其后的重渲染重置到末尾。
 */
async function selectRange(textarea: HTMLTextAreaElement, start: number, end = start) {
  await act(async () => {
    textarea.focus();
  });
  textarea.setSelectionRange(start, end);
  fireEvent.select(textarea);
  await waitFor(() => expect(textarea.selectionStart).toBe(start));
}

describe('V3 笔记编辑器排版工具栏', () => {
  it('编辑区顶部有七个可访问的格式按钮，真实点击可切换六种行格式并再次点击取消', async () => {
    const user = userEvent.setup();
    const { textarea, toolbar } = await openEditor('任务内容');
    expect(within(toolbar).getAllByRole('button')).toHaveLength(7);
    for (const name of [
      '一级标题',
      '二级标题',
      '三级标题',
      '无序列表',
      '待办事项',
      '已完成事项',
      '加粗',
    ]) {
      expect(within(toolbar).getByRole('button', { name })).toHaveAttribute(
        'aria-pressed',
        'false',
      );
    }
    expect(
      toolbar.compareDocumentPosition(textarea) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();

    await selectRange(textarea, 1);
    const steps = [
      ['一级标题', '# 任务内容', 'h1'],
      ['二级标题', '## 任务内容', 'h2'],
      ['三级标题', '### 任务内容', 'h3'],
      ['无序列表', '- 任务内容', 'bullet'],
      ['待办事项', '- [ ] 任务内容', 'todo'],
      ['已完成事项', '- [x] 任务内容', 'done'],
    ] as const;
    let previous: string | null = null;
    for (const [name, expected, format] of steps) {
      await user.click(within(toolbar).getByRole('button', { name }));
      expect(textarea.value).toBe(expected);
      const current = within(toolbar).getByRole('button', { name });
      expect(current).toHaveAttribute('aria-pressed', 'true');
      if (previous) {
        expect(within(toolbar).getByRole('button', { name: previous })).toHaveAttribute(
          'aria-pressed',
          'false',
        );
      }
      previous = name;
      expect(format).toBeTruthy();
      // 格式化不夺走输入焦点，可继续直接在正文里输入。
      expect(document.activeElement).toBe(textarea);
    }
    await user.click(within(toolbar).getByRole('button', { name: '已完成事项' }));
    expect(textarea.value).toBe('任务内容');
    for (const button of within(toolbar).getAllByRole('button')) {
      expect(button).toHaveAttribute('aria-pressed', 'false');
    }
  });

  it('真实选区切换时只激活对应格式，选中普通文字加粗后再点取消，选区随正文映射', async () => {
    const user = userEvent.setup();
    const { textarea, toolbar } = await openEditor('这是重点内容');
    const bold = within(toolbar).getByRole('button', { name: '加粗' });

    await selectRange(textarea, 2, 4);
    expect(bold).toHaveAttribute('aria-pressed', 'false');
    await user.click(bold);
    expect(textarea.value).toBe('这是**重点**内容');
    expect(textarea.selectionStart).toBe(4);
    expect(textarea.selectionEnd).toBe(6);
    expect(bold).toHaveAttribute('aria-pressed', 'true');
    await waitFor(() => expect(bold).toHaveAttribute('aria-pressed', 'true'));

    await user.click(bold);
    expect(textarea.value).toBe('这是重点内容');
    expect(textarea.selectionStart).toBe(2);
    expect(textarea.selectionEnd).toBe(4);
    expect(bold).toHaveAttribute('aria-pressed', 'false');
  });

  it('折叠光标点击加粗插入居中的空标记，可直接输入中文，再点取消整段', async () => {
    const user = userEvent.setup();
    const { textarea, toolbar } = await openEditor('abc');
    const bold = within(toolbar).getByRole('button', { name: '加粗' });
    await selectRange(textarea, 1);
    await user.click(bold);
    expect(textarea.value).toBe('a****bc');
    expect(textarea.selectionStart).toBe(3);
    expect(textarea.selectionEnd).toBe(3);
    expect(bold).toHaveAttribute('aria-pressed', 'true');

    await user.keyboard('重点');
    expect(textarea.value).toBe('a**重点**bc');
    expect(bold).toHaveAttribute('aria-pressed', 'true');
    await user.click(bold);
    expect(textarea.value).toBe('a重点bc');
    expect(textarea.selectionStart).toBe(3);
    expect(bold).toHaveAttribute('aria-pressed', 'false');
  });

  it('真实光标在单行与多行之间移动时标题/列表激活态实时更新', async () => {
    const { textarea, toolbar } = await openEditor('# 标题\n正文');
    const h1 = within(toolbar).getByRole('button', { name: '一级标题' });
    await selectRange(textarea, 3);
    await waitFor(() => expect(h1).toHaveAttribute('aria-pressed', 'true'));
    await selectRange(textarea, 6);
    await waitFor(() => expect(h1).toHaveAttribute('aria-pressed', 'false'));
  });

  it('选中多行（包含空行）点击待办后统一为未完成待办，再点一次全部取消且空行保留', async () => {
    const user = userEvent.setup();
    const original = '第一行\n\n第二行\n第三行';
    const { textarea, toolbar } = await openEditor(original);
    const todo = within(toolbar).getByRole('button', { name: '待办事项' });
    await selectRange(textarea, 0, original.length);
    await user.click(todo);
    expect(textarea.value).toBe('- [ ] 第一行\n\n- [ ] 第二行\n- [ ] 第三行');
    await waitFor(() => expect(todo).toHaveAttribute('aria-pressed', 'true'));
    await user.click(todo);
    expect(textarea.value).toBe(original);
    expect(todo).toHaveAttribute('aria-pressed', 'false');
  });

  it('输入与排版操作可撤销重做；撤销后再输入会清空重做栈', async () => {
    const user = userEvent.setup();
    const { textarea, toolbar } = await openEditor('abc');
    await selectRange(textarea, 3);
    await user.keyboard('d');
    expect(textarea.value).toBe('abcd');
    await user.keyboard('{Control>}z{/Control}');
    expect(textarea.value).toBe('abc');
    expect(textarea.selectionStart).toBe(3);
    await user.keyboard('{Control>}y{/Control}');
    expect(textarea.value).toBe('abcd');
    expect(textarea.selectionStart).toBe(4);

    // 工具栏修改也进入同一撤销历史。
    await selectRange(textarea, 0, 4);
    await user.click(within(toolbar).getByRole('button', { name: '一级标题' }));
    expect(textarea.value).toBe('# abcd');
    expect(document.activeElement).toBe(textarea);
    await user.keyboard('{Control>}z{/Control}');
    expect(textarea.value).toBe('abcd');
    await user.keyboard('{Control>}{Shift>}z{/Shift}{/Control}');
    expect(textarea.value).toBe('# abcd');
    await user.keyboard('{Control>}z{/Control}');
    expect(textarea.value).toBe('abcd');

    // 撤销之后新的输入会形成新分支，旧的重做结果不能复活。
    await selectRange(textarea, 4);
    await user.keyboard('X');
    expect(textarea.value).toBe('abcdX');
    await user.keyboard('{Control>}y{/Control}');
    await user.keyboard('{Control>}{Shift>}z{/Shift}{/Control}');
    expect(textarea.value).toBe('abcdX');
  });

  it('格式化后自动保存到本地数据库，重新打开仍保留排版标记', async () => {
    const user = userEvent.setup();
    const { note, textarea, toolbar } = await openEditor('需要保存\n第二行');
    await selectRange(textarea, 0, 2);
    await user.click(within(toolbar).getByRole('button', { name: '一级标题' }));
    await user.click(within(toolbar).getByRole('button', { name: '加粗' }));
    expect(textarea.value).toBe('# **需要**保存\n第二行');
    await waitFor(
      async () => {
        expect((await getNote(note.id))?.content).toBe('# **需要**保存\n第二行');
      },
      { timeout: 3000 },
    );
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('已保存'));
  });

  it('输入法组合期间工具栏和撤销快捷键不打断，组合结束可一次撤销整段输入', async () => {
    const user = userEvent.setup();
    const { textarea, toolbar } = await openEditor('abc');
    await selectRange(textarea, 3);
    fireEvent.compositionStart(textarea);
    fireEvent.change(textarea, { target: { value: 'abcni' } });
    expect(textarea.value).toBe('abcni');
    await user.click(within(toolbar).getByRole('button', { name: '一级标题' }));
    expect(textarea.value).toBe('abcni');
    fireEvent.keyDown(textarea, { key: 'z', code: 'KeyZ', ctrlKey: true });
    expect(textarea.value).toBe('abcni');
    fireEvent.compositionEnd(textarea);
    expect(textarea.value).toBe('abcni');
    await user.keyboard('{Control>}z{/Control}');
    expect(textarea.value).toBe('abc');
  });
});

describe('V3 笔记安全排版预览', () => {
  it('预览渲染标题、列表、加粗与可点击清单，不渲染任何富文本 HTML', async () => {
    const user = userEvent.setup();
    const original =
      '# 一级\n## 二级\n### 三级\n- 普通项目\n- [ ] **待办重点**\n- [x] 已完成\n**<img src=x onerror=alert(1)>**\n#### 四级原文';
    const { textarea } = await openEditor(original);
    await selectRange(textarea, 2, 4);
    await user.click(screen.getByRole('button', { name: '预览排版' }));
    const preview = await screen.findByLabelText('笔记预览');
    expect(screen.queryByRole('toolbar')).not.toBeInTheDocument();
    expect(within(preview).getByRole('heading', { level: 2, name: '一级' })).toBeInTheDocument();
    expect(within(preview).getByRole('heading', { level: 3, name: '二级' })).toBeInTheDocument();
    expect(within(preview).getByRole('heading', { level: 4, name: '三级' })).toBeInTheDocument();
    expect(within(preview).getByText('普通项目')).toBeInTheDocument();
    // 仍按原样显示：不会新增一级..四级之外更多标题层级。
    expect(within(preview).getByText('#### 四级原文')).toBeInTheDocument();
    const pending = within(preview).getByRole('checkbox', { name: '标记完成：待办重点' });
    const done = within(preview).getByRole('checkbox', { name: '取消完成：已完成' });
    expect(pending).toHaveAttribute('aria-checked', 'false');
    expect(done).toHaveAttribute('aria-checked', 'true');
    expect(within(pending.parentElement!).getByText('待办重点').tagName).toBe('STRONG');
    expect(within(preview).getByText('<img src=x onerror=alert(1)>').tagName).toBe('STRONG');
    expect(preview.querySelector('img')).toBeNull();

    await user.click(pending);
    expect(within(preview).getByRole('checkbox', { name: '取消完成：待办重点' })).toHaveAttribute(
      'aria-checked',
      'true',
    );
    expect(within(preview).getByText('待办重点').tagName).toBe('STRONG');

    await user.click(screen.getByRole('button', { name: '返回编辑' }));
    const again = (await screen.findByLabelText('笔记正文')) as HTMLTextAreaElement;
    expect(again.value).toContain('- [x] **待办重点**');
    // 离开编辑再回来，原选区与撤销历史仍在；撤销恢复预览中勾选的那一行。
    expect(again.selectionStart).toBe(2);
    expect(again.selectionEnd).toBe(4);
    await user.keyboard('{Control>}z{/Control}');
    expect(again.value).toBe(original);
  });

  it('NoteMarkdown 转义所有内容并保留普通段落、未配对星号与空清单', () => {
    const { container } = render(
      <NoteMarkdown
        content={'纯文本 <script>alert(1)</script>\n未配对 **星号\n- [ ] \n- [x] 完成'}
        onToggleChecklist={() => {}}
      />,
    );
    expect(container.querySelector('script')).toBeNull();
    expect(container.textContent).toContain('纯文本 <script>alert(1)</script>');
    expect(container.textContent).toContain('未配对 **星号');
    expect(screen.getByRole('checkbox', { name: '标记完成：' })).toHaveAttribute(
      'aria-checked',
      'false',
    );
    expect(screen.getByRole('checkbox', { name: '取消完成：完成' })).toHaveAttribute(
      'aria-checked',
      'true',
    );
    expect(container.querySelector('strong')).toBeNull();
  });
});

describe('V3 笔记编辑页固定视口布局', () => {
  it('笔记详情锁定应用外壳，正文使用固定行数由自身滚动而不是 autoSize 撑高整页', async () => {
    const { textarea } = await openEditor('长文测试');
    expect(document.querySelector('.app-shell')).toHaveClass('app-shell--note-editor');
    expect(textarea).toHaveAttribute('rows', '16');
    // autoSize 会在 TextArea 上写内联 height；没有它，高度才由固定工作区的 flex 分配。
    expect(textarea.style.height).toBe('');
    expect(screen.getByRole('region', { name: '笔记编辑器' })).toContainElement(textarea);
  });

  it('笔记列表与其他普通页面仍使用原有可滚动页面布局', async () => {
    renderApp('/notes');
    await screen.findByRole('heading', { level: 1, name: '笔记' });
    expect(document.querySelector('.app-shell')).not.toHaveClass('app-shell--note-editor');
  });
});
