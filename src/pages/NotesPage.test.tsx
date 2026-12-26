import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it } from 'vitest';

import { db } from '@/db/db';
import { createNote, getNote, listDeletedNotes, listNotes, toggleNotePin } from '@/services/notes';
import { renderApp, resetAppDatabase } from '@/test/app';

beforeEach(async () => {
  await resetAppDatabase();
});

describe('V3 笔记页面', () => {
  it('新建后在编辑器中输入自动保存，预览可勾选清单并返回列表看到笔记', async () => {
    const user = userEvent.setup();
    renderApp('/notes');
    expect(await screen.findByRole('heading', { level: 1, name: '笔记' })).toBeInTheDocument();
    expect(await screen.findByText('还没有笔记')).toBeInTheDocument();
    expect(await screen.findByRole('button', { name: /新\s*建\s*笔\s*记/ })).toBeEnabled();

    await user.click(screen.getByRole('button', { name: /新\s*建\s*笔\s*记/ }));
    const title = await screen.findByLabelText('笔记标题');
    expect(await screen.findByRole('status')).toHaveTextContent('已保存');
    await user.type(title, '我的第一篇笔记');
    const content = screen.getByLabelText('笔记正文');
    await user.click(content);
    await user.paste('# 今日重点\n- [ ] 第一项任务\n- [x] 已完成任务\n- 普通列表');
    await waitFor(
      async () => {
        const [note] = await listNotes();
        expect(note).toMatchObject({
          title: '我的第一篇笔记',
          content: '# 今日重点\n- [ ] 第一项任务\n- [x] 已完成任务\n- 普通列表',
          category: 'uncategorized',
        });
      },
      { timeout: 3000 },
    );
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('已保存'));

    await user.click(screen.getByRole('button', { name: '预览排版' }));
    const preview = screen.getByLabelText('笔记预览');
    expect(within(preview).getByRole('heading', { name: '今日重点' })).toBeInTheDocument();
    const pending = within(preview).getByRole('checkbox', { name: '标记完成：第一项任务' });
    expect(pending).toHaveAttribute('aria-checked', 'false');
    expect(within(preview).getByText('普通列表')).toBeInTheDocument();
    await user.click(pending);
    expect(within(preview).getByRole('checkbox', { name: '取消完成：第一项任务' })).toHaveAttribute(
      'aria-checked',
      'true',
    );
    await waitFor(
      async () => {
        const [note] = await listNotes();
        expect(note?.content).toContain('- [x] 第一项任务');
      },
      { timeout: 3000 },
    );

    await user.click(screen.getByRole('button', { name: /返回笔记列表/ }));
    expect(await screen.findByRole('heading', { level: 1, name: '笔记' })).toBeInTheDocument();
    expect(
      await screen.findByRole('link', { name: '打开笔记 我的第一篇笔记' }),
    ).toBeInTheDocument();
  });

  it('标题/正文搜索与分类筛选组合生效，计数不随搜索词丢失', async () => {
    const user = userEvent.setup();
    await createNote({ title: '项目会议', content: '讨论 alpha 里程碑', category: 'work' });
    await createNote({ title: '阅读清单', content: 'Alpha 入门书', category: 'study' });
    await createNote({ title: '周末散步', content: '去公园', category: 'life' });
    renderApp('/notes');
    expect(
      await screen.findByRole('link', { name: '打开笔记 项目会议' }, { timeout: 5000 }),
    ).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /全部\s*3/ })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /工作\s*1/ })).toBeInTheDocument();

    await user.type(screen.getByLabelText('搜索笔记'), 'ALPHA');
    expect(screen.getByRole('link', { name: '打开笔记 项目会议' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: '打开笔记 阅读清单' })).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: '打开笔记 周末散步' })).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /学习\s*1/ }));
    expect(screen.getByRole('link', { name: '打开笔记 阅读清单' })).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: '打开笔记 项目会议' })).not.toBeInTheDocument();
    await user.clear(screen.getByLabelText('搜索笔记'));
    await user.type(screen.getByLabelText('搜索笔记'), '不存在的关键字');
    expect(screen.getByText('没有匹配的笔记')).toBeInTheDocument();
    await user.clear(screen.getByLabelText('搜索笔记'));
    await user.click(screen.getByRole('button', { name: /全部\s*3/ }));
    expect(screen.getByRole('link', { name: '打开笔记 项目会议' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: '打开笔记 周末散步' })).toBeInTheDocument();
  });

  it('卡片置顶立即写库并排在普通笔记之前；下拉删除移入回收站', async () => {
    const user = userEvent.setup();
    const first = await createNote({ title: '第一条普通笔记', content: '正文一' });
    const second = await createNote({ title: '第二条普通笔记', content: '正文二' });
    renderApp('/notes');
    const firstCard = await screen.findByRole(
      'link',
      { name: '打开笔记 第一条普通笔记' },
      { timeout: 3000 },
    );
    const secondCard = screen.getByRole('link', { name: '打开笔记 第二条普通笔记' });
    await user.click(within(secondCard).getByRole('button', { name: '置顶此笔记' }));
    await waitFor(async () => expect((await getNote(second.id))?.isPinned).toBe(true));
    const titles = () =>
      [...document.querySelectorAll('.note-card')].map(
        (node) => node.querySelector('.note-card__title')?.textContent,
      );
    await waitFor(() => expect(titles()).toEqual(['第二条普通笔记', '第一条普通笔记']));
    expect(within(firstCard).getByRole('button', { name: '置顶此笔记' })).toBeInTheDocument();

    await user.click(within(secondCard).getByRole('button', { name: '取消置顶' }));
    await waitFor(async () => expect((await getNote(second.id))?.isPinned).toBe(false));
    await waitFor(() => expect(titles()).toEqual(['第一条普通笔记', '第二条普通笔记']));
    // 直接经由服务验证：置顶切换不会改动正文、创建时间或删除状态。
    const pinnedAgain = await toggleNotePin(first.id);
    expect(pinnedAgain).toMatchObject({ content: '正文一', isPinned: true, deletedAt: null });
    await toggleNotePin(first.id);

    await user.click(within(firstCard).getByRole('button', { name: '笔记更多操作' }));
    const menu = await waitFor(() => {
      const items = document.querySelectorAll<HTMLElement>(
        '.ant-dropdown:not(.ant-dropdown-hidden) .ant-dropdown-menu-item',
      );
      if (!items.length) throw new Error('笔记更多操作菜单尚未打开');
      return items;
    });
    await user.click(menu[menu.length - 1]!);
    expect((await screen.findAllByText('删除笔记？')).length).toBeGreaterThan(0);
    expect(screen.getByText(/「第一条普通笔记」将移入回收站/)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /^删\s*除$/ }));
    await waitFor(async () => expect(await getNote(first.id)).toBeNull());
    expect(await listDeletedNotes()).toHaveLength(1);
    expect(await db.notes.get(first.id)).toMatchObject({ deletedAt: expect.any(String) });
    await waitFor(() =>
      expect(
        screen.queryByRole('link', { name: '打开笔记 第一条普通笔记' }),
      ).not.toBeInTheDocument(),
    );
    expect(screen.getByRole('link', { name: '打开笔记 第二条普通笔记' })).toBeInTheDocument();
  });

  it('不存在的笔记地址显示明确缺省状态，不永久停在加载中', async () => {
    renderApp('/notes/not-exist');
    expect(await screen.findByText('这条笔记不存在或已被删除。')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '返回笔记列表' })).toBeInTheDocument();
  });
});
