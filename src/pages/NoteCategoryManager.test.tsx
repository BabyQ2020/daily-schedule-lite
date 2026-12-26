import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it } from 'vitest';

import { createNote, listNotes } from '@/services/notes';
import { createNoteCategory, listNoteCategories } from '@/services/noteCategories';
import { renderApp, resetAppDatabase } from '@/test/app';

beforeEach(async () => {
  await resetAppDatabase();
});

function categoryFilters() {
  return screen.getByRole('group', { name: '按分类筛选笔记' });
}

function confirmDialog() {
  return screen
    .queryAllByRole('dialog')
    .find((dialog) => dialog.textContent?.includes('删除分类「摘抄」？'));
}

describe('V3.0 笔记自定义分类管理界面', () => {
  it('可从笔记首页管理分类：校验空名/重名、新增、改名，内置分类只读且自定义排在内置之后', async () => {
    const user = userEvent.setup();
    renderApp('/notes');
    expect(await screen.findByRole('heading', { level: 1, name: '笔记' })).toBeInTheDocument();
    await screen.findByText('还没有笔记');

    await user.click(screen.getByRole('button', { name: /管理分类/ }));
    const dialog = await screen.findByRole('dialog', { name: '管理分类' });
    const rows = () => within(dialog).getAllByRole('listitem');
    expect(rows()).toHaveLength(4);
    expect(within(dialog).getAllByText('内置')).toHaveLength(4);
    expect(within(dialog).getAllByText('受保护')).toHaveLength(4);
    expect(
      within(dialog).queryByRole('button', { name: /修改分类|删除分类/ }),
    ).not.toBeInTheDocument();

    const input = within(dialog).getByLabelText('新分类名称');
    const add = within(dialog).getByRole('button', { name: /新增分类/ });
    await user.click(add);
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('分类名称不能为空。');
    expect(await listNoteCategories()).toEqual([]);

    await user.type(input, '  爱车养护  ');
    await user.click(add);
    await waitFor(async () =>
      expect((await listNoteCategories()).map((item) => item.name)).toEqual(['爱车养护']),
    );
    expect(await within(dialog).findByText('爱车养护')).toBeInTheDocument();
    await waitFor(() => expect(input).toHaveValue(''), { timeout: 5000 });

    await user.type(input, '爱车养护');
    await user.click(add);
    expect(await within(dialog).findByRole('alert')).toHaveTextContent(
      '分类名称已存在，请换一个名称。',
    );
    await user.clear(input);
    await user.type(input, '工作');
    await user.click(add);
    expect(await within(dialog).findByRole('alert')).toHaveTextContent(
      '分类名称与内置分类重复，请换一个名称。',
    );

    await user.clear(input);
    await user.type(input, '洗车');
    await user.click(add);
    await waitFor(async () =>
      expect((await listNoteCategories()).map((item) => item.name)).toEqual(['爱车养护', '洗车']),
    );
    expect(await within(dialog).findByText('洗车')).toBeInTheDocument();
    expect(rows()).toHaveLength(6);

    await user.click(within(dialog).getByRole('button', { name: '修改分类 洗车' }));
    const rename = within(dialog).getByLabelText('修改分类名称 洗车');
    expect(rename).toHaveValue('洗车');
    await user.clear(rename);
    await user.type(rename, '爱车养护');
    await user.click(within(dialog).getByRole('button', { name: /保\s*存/ }));
    expect(await within(dialog).findByRole('alert')).toHaveTextContent(
      '分类名称已存在，请换一个名称。',
    );
    expect((await listNoteCategories()).map((item) => item.name)).toEqual(['爱车养护', '洗车']);

    await user.clear(rename);
    await user.type(rename, '车辆保养');
    await user.click(within(dialog).getByRole('button', { name: /保\s*存/ }));
    await waitFor(async () =>
      expect((await listNoteCategories()).map((item) => item.name)).toEqual([
        '爱车养护',
        '车辆保养',
      ]),
    );
    expect(await within(dialog).findByText('车辆保养')).toBeInTheDocument();
    expect(rows()).toHaveLength(6);

    await user.click(within(dialog).getByRole('button', { name: /完\s*成/ }));
    await waitFor(() =>
      expect(screen.queryByRole('dialog', { name: '管理分类' })).not.toBeInTheDocument(),
    );
    const filters = categoryFilters();
    expect(
      within(filters)
        .getAllByRole('button')
        .map((button) => button.querySelector('span')?.textContent),
    ).toEqual(['全部', '工作', '学习', '生活', '未分类', '爱车养护', '车辆保养']);
  });

  it('新分类立即可用于新建笔记并参与筛选；编辑时可改到另一个自定义分类且保留原笔记', async () => {
    const user = userEvent.setup();
    renderApp('/notes');
    expect(await screen.findByRole('heading', { level: 1, name: '笔记' })).toBeInTheDocument();
    await screen.findByText('还没有笔记');

    await user.click(screen.getByRole('button', { name: /管理分类/ }));
    const dialog = await screen.findByRole('dialog', { name: '管理分类' });
    await user.type(within(dialog).getByLabelText('新分类名称'), '摘抄');
    await user.click(within(dialog).getByRole('button', { name: /新增分类/ }));
    await waitFor(async () =>
      expect((await listNoteCategories()).map((item) => item.name)).toEqual(['摘抄']),
    );
    const [excerpt] = await listNoteCategories();
    if (!excerpt) throw new Error('测试分类未创建');
    await user.click(within(dialog).getByRole('button', { name: /完\s*成/ }));
    await waitFor(() =>
      expect(screen.queryByRole('dialog', { name: '管理分类' })).not.toBeInTheDocument(),
    );
    expect(
      within(categoryFilters()).getByRole('button', { name: /^摘抄\s*0$/ }),
    ).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: /新\s*建\s*笔\s*记/ }));
    const title = await screen.findByLabelText('笔记标题');
    expect(await screen.findByRole('status')).toHaveTextContent('已保存');
    const picker = screen.getByRole('combobox', { name: '笔记分类' });
    fireEvent.mouseDown(picker);
    await user.click(
      await screen.findByText('摘抄', { selector: '.ant-select-item-option-content' }),
    );
    await user.type(title, '好句摘录');
    const content = screen.getByLabelText('笔记正文');
    await user.click(content);
    await user.paste('慢慢来，比较快。');
    await waitFor(
      async () => {
        const [note] = await listNotes();
        expect(note).toMatchObject({
          title: '好句摘录',
          content: '慢慢来，比较快。',
          category: excerpt.id,
        });
      },
      { timeout: 3000 },
    );
    const [saved] = await listNotes();
    if (!saved) throw new Error('测试笔记未创建');
    const originalId = saved.id;

    await user.click(screen.getByRole('button', { name: /返回笔记列表/ }));
    expect(await screen.findByRole('heading', { level: 1, name: '笔记' })).toBeInTheDocument();
    const card = await screen.findByRole('link', { name: '打开笔记 好句摘录' });
    expect(within(card).getByText('摘抄')).toBeInTheDocument();
    await user.click(within(categoryFilters()).getByRole('button', { name: /^摘抄\s*1$/ }));
    expect(screen.getByRole('link', { name: '打开笔记 好句摘录' })).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: '打开笔记 周报' })).not.toBeInTheDocument();

    const vehicle = await createNoteCategory('车辆保养');
    await waitFor(
      () =>
        expect(
          within(categoryFilters()).getByRole('button', { name: /^车辆保养\s*0$/ }),
        ).toBeInTheDocument(),
      { timeout: 5000 },
    );
    await user.click(screen.getByRole('link', { name: '打开笔记 好句摘录' }));
    await screen.findByLabelText('笔记标题');
    const editPicker = screen.getByRole('combobox', { name: '笔记分类' });
    fireEvent.mouseDown(editPicker);
    await user.click(
      await screen.findByText('车辆保养', { selector: '.ant-select-item-option-content' }),
    );
    await waitFor(
      async () => {
        const [note] = await listNotes();
        expect(note).toMatchObject({ id: originalId, title: '好句摘录', category: vehicle.id });
      },
      { timeout: 3000 },
    );

    await user.click(screen.getByRole('button', { name: /返回笔记列表/ }));
    expect(await screen.findByRole('heading', { level: 1, name: '笔记' })).toBeInTheDocument();
    expect(
      await within(categoryFilters()).findByRole('button', { name: /^车辆保养\s*1$/ }),
    ).toBeInTheDocument();
    expect(
      within(categoryFilters()).getByRole('button', { name: /^摘抄\s*0$/ }),
    ).toBeInTheDocument();
    await user.click(within(categoryFilters()).getByRole('button', { name: /^车辆保养\s*1$/ }));
    const movedCard = await screen.findByRole('link', { name: '打开笔记 好句摘录' });
    expect(within(movedCard).getByText('车辆保养')).toBeInTheDocument();
    expect((await listNotes()).map((note) => note.id)).toEqual([originalId]);
  });

  it('删除自定义分类先二次确认；取消不生效，确认后不删笔记、归入未分类、计数与筛选即时更新', async () => {
    const user = userEvent.setup();
    const excerpt = await createNoteCategory('摘抄');
    const vehicle = await createNoteCategory('车辆保养');
    const first = await createNote({
      title: '好句摘录',
      content: '慢慢来，比较快。',
      category: excerpt.id,
    });
    const second = await createNote({
      title: '行车记录',
      content: '今天保养了轮胎。',
      category: excerpt.id,
    });
    const work = await createNote({ title: '周报', content: '本周按计划推进。', category: 'work' });
    renderApp('/notes');
    expect(
      await screen.findByRole('link', { name: '打开笔记 好句摘录' }, { timeout: 5000 }),
    ).toBeInTheDocument();
    await user.click(within(categoryFilters()).getByRole('button', { name: /^摘抄\s*2$/ }));
    expect(screen.getByRole('link', { name: '打开笔记 行车记录' })).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: '打开笔记 周报' })).not.toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: /管理分类/ }));
    const dialog = await screen.findByRole('dialog', { name: '管理分类' });
    expect(
      within(dialog).getByRole('button', { name: `修改分类 ${vehicle.name}` }),
    ).toBeInTheDocument();

    await user.click(within(dialog).getByRole('button', { name: '删除分类 摘抄' }));
    await waitFor(() => expect(confirmDialog()).toBeTruthy(), { timeout: 3000 });
    let confirm = confirmDialog()!;
    expect(confirm).toHaveTextContent('该分类下的笔记不会被删除，将自动归入「未分类」');
    await user.click(within(confirm).getByRole('button', { name: /取\s*消/ }));
    await waitFor(() => expect(confirmDialog()).toBeUndefined(), { timeout: 3000 });
    expect((await listNoteCategories()).map((item) => item.name)).toEqual(['摘抄', '车辆保养']);
    expect((await listNotes()).find((note) => note.id === first.id)?.category).toBe(excerpt.id);

    await user.click(within(dialog).getByRole('button', { name: '删除分类 摘抄' }));
    await waitFor(() => expect(confirmDialog()).toBeTruthy(), { timeout: 3000 });
    confirm = confirmDialog()!;
    await user.click(within(confirm).getByRole('button', { name: '删除分类' }));
    await waitFor(async () =>
      expect((await listNoteCategories()).map((item) => item.name)).toEqual(['车辆保养']),
    );
    await waitFor(() => expect(confirmDialog()).toBeUndefined(), { timeout: 3000 });
    await waitFor(() => expect(within(dialog).queryByText('摘抄')).not.toBeInTheDocument(), {
      timeout: 5000,
    });
    expect(within(dialog).getByText('车辆保养')).toBeInTheDocument();
    expect(
      within(dialog).getByRole('button', { name: `修改分类 ${vehicle.name}` }),
    ).toBeInTheDocument();

    const remaining = await listNotes();
    expect(remaining.map((note) => note.id).sort()).toEqual([first.id, second.id, work.id].sort());
    expect((await listNotes()).find((note) => note.id === first.id)).toMatchObject({
      title: '好句摘录',
      content: '慢慢来，比较快。',
      category: 'uncategorized',
    });
    expect((await listNotes()).find((note) => note.id === second.id)).toMatchObject({
      title: '行车记录',
      content: '今天保养了轮胎。',
      category: 'uncategorized',
    });
    expect((await listNotes()).find((note) => note.id === work.id)?.category).toBe('work');

    await waitFor(
      () =>
        expect(
          within(categoryFilters()).getByRole('button', { name: /^全部\s*3$/ }),
        ).toHaveAttribute('aria-pressed', 'true'),
      { timeout: 5000 },
    );
    expect(screen.queryByRole('button', { name: /^摘抄\s*/ })).not.toBeInTheDocument();
    expect(
      within(categoryFilters()).getByRole('button', { name: /^未分类\s*2$/ }),
    ).toBeInTheDocument();
    expect(
      within(categoryFilters()).getByRole('button', { name: /^车辆保养\s*0$/ }),
    ).toBeInTheDocument();
    expect(screen.getByRole('link', { name: '打开笔记 周报' })).toBeInTheDocument();
    const firstAfter = screen.getByRole('link', { name: '打开笔记 好句摘录' });
    expect(within(firstAfter).getByText('未分类')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: '打开笔记 行车记录' })).toBeInTheDocument();

    // 原有编辑入口仍可显示、修改归入未分类的笔记，自动保存不回写已删除的分类引用。
    await user.click(within(dialog).getByRole('button', { name: /完\s*成/ }));
    await waitFor(
      () => expect(screen.queryByRole('dialog', { name: '管理分类' })).not.toBeInTheDocument(),
      { timeout: 3000 },
    );
    await user.click(screen.getByRole('link', { name: '打开笔记 好句摘录' }));
    expect(await screen.findByLabelText('笔记标题')).toHaveValue('好句摘录');
    expect(
      screen.getByText('未分类', { selector: '.ant-select-selection-item' }),
    ).toBeInTheDocument();
    const body = screen.getByLabelText('笔记正文');
    await user.clear(body);
    await user.paste('删除分类后仍可编辑。');
    await waitFor(
      async () => {
        expect((await listNotes()).find((note) => note.id === first.id)).toMatchObject({
          title: '好句摘录',
          content: '删除分类后仍可编辑。',
          category: 'uncategorized',
        });
      },
      { timeout: 3000 },
    );
  });
});
