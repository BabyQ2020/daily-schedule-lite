import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import type { WorkbenchDatabase } from '@/db/db';
import {
  createNote,
  filterNotes,
  getNote,
  listDeletedNotes,
  listNotes,
  purgeNote,
  reorderNormalNotes,
  restoreNote,
  softDeleteNote,
  sortNotes,
  toggleNotePin,
  updateNote,
} from '@/services/notes';
import { createTestDatabase, destroyTestDatabase } from '@/test/db';

let database: WorkbenchDatabase;

beforeEach(() => {
  database = createTestDatabase('notes-v3');
});

afterEach(async () => {
  await destroyTestDatabase(database);
});

describe('V3 笔记仓储', () => {
  it('新笔记使用独立表与默认值，排序值递增且不写入任务', async () => {
    const first = await createNote({}, database);
    const second = await createNote(
      { title: '  学习笔记  ', content: '# 标题\n- [ ] 待办', category: 'study' },
      database,
    );
    expect(first).toMatchObject({
      title: '',
      content: '',
      category: 'uncategorized',
      isPinned: false,
      sortOrder: 0,
      deletedAt: null,
    });
    expect(first.id).not.toBe(second.id);
    expect(second).toMatchObject({ title: '  学习笔记  ', category: 'study', sortOrder: 1 });
    expect(await database.notes.count()).toBe(2);
    expect(await database.tasks.count()).toBe(0);
    expect(await database.projects.count()).toBe(0);
    expect(await listNotes({}, database)).toHaveLength(2);
    expect(await getNote(first.id, database)).toEqual(first);
  });

  it('更新修改可编辑字段并刷新 updatedAt，不存在的笔记报错', async () => {
    const note = await createNote({ title: '旧标题', content: '旧内容' }, database);
    const updated = await updateNote(
      note.id,
      { title: '新标题', content: '第一行\n第二行', category: 'life' },
      database,
    );
    expect(updated).toMatchObject({
      id: note.id,
      title: '新标题',
      content: '第一行\n第二行',
      category: 'life',
      isPinned: false,
      sortOrder: note.sortOrder,
      createdAt: note.createdAt,
    });
    expect(updated.updatedAt >= note.updatedAt).toBe(true);
    await expect(updateNote('missing', { title: 'x' }, database)).rejects.toThrow(
      '笔记不存在或已删除。',
    );
  });

  it('搜索标题和正文、按分类组合过滤，并忽略大小写与查询首尾空白', async () => {
    await createNote({ title: 'Alpha 会议', content: '讨论 roadmap', category: 'work' }, database);
    await createNote(
      { title: '阅读书单', content: '人工智能 alpha 入门', category: 'study' },
      database,
    );
    await createNote({ title: '周末计划', content: '去公园散步', category: 'life' }, database);
    const all = await listNotes({}, database);
    expect(filterNotes(all, ' ALPHA ', 'all').map((note) => note.title)).toHaveLength(2);
    expect(filterNotes(all, 'alpha', 'work').map((note) => note.title)).toEqual(['Alpha 会议']);
    expect(filterNotes(all, '去公园', 'study')).toEqual([]);
    expect(filterNotes(all, '', 'life').map((note) => note.title)).toEqual(['周末计划']);
    expect(await listNotes({ query: '人工智能', category: 'study' }, database)).toHaveLength(1);
    expect(await listNotes({ category: 'work' }, database)).toHaveLength(1);
  });

  it('置顶始终排在普通笔记之前，取消置顶后回到普通笔记末尾', async () => {
    const a = await createNote({ title: 'A' }, database);
    const b = await createNote({ title: 'B' }, database);
    const c = await createNote({ title: 'C' }, database);
    await toggleNotePin(b.id, database);
    expect((await listNotes({}, database)).map((note) => note.title)).toEqual(['B', 'A', 'C']);
    await updateNote(b.id, { content: '置顶笔记修改内容也不应改变其置顶位置' }, database);
    expect((await listNotes({}, database)).map((note) => note.title)).toEqual(['B', 'A', 'C']);
    await toggleNotePin(b.id, database);
    expect((await listNotes({}, database)).map((note) => note.title)).toEqual(['A', 'C', 'B']);
    const pinned = await toggleNotePin(c.id, database);
    expect(pinned.isPinned).toBe(true);
    expect((await listNotes({}, database)).map((note) => note.title)).toEqual(['C', 'A', 'B']);
    expect(sortNotes(await database.notes.toArray())[0]?.id).toBe(c.id);
    expect(a.id).not.toBe(b.id);
  });

  it('手工拖动排序持久化普通笔记顺序，不改变置顶组、修改时间或正文', async () => {
    const a = await createNote({ title: 'A', content: 'a' }, database);
    const b = await createNote({ title: 'B', content: 'b' }, database);
    const c = await createNote({ title: 'C', content: 'c' }, database);
    const pinned = await toggleNotePin(c.id, database);
    const beforeA = await getNote(a.id, database);
    await reorderNormalNotes([b.id, a.id], database);
    const ordered = await listNotes({}, database);
    expect(ordered.map((note) => note.title)).toEqual(['C', 'B', 'A']);
    expect(ordered[0]).toEqual(pinned);
    const movedA = ordered.find((note) => note.id === a.id)!;
    expect(movedA).toEqual({ ...beforeA, sortOrder: movedA.sortOrder });
    expect(movedA.title).toBe('A');
    expect(movedA.content).toBe('a');
    expect(movedA.updatedAt).toBe(beforeA?.updatedAt);
    // 重新读取仍保持顺序（未只存在内存状态）。
    expect((await database.notes.get(b.id))?.sortOrder).toBeLessThan(
      (await database.notes.get(a.id))!.sortOrder,
    );
  });

  it('非法排序（缺项、多项、重复、含置顶项）被拒绝且不部分写入', async () => {
    const a = await createNote({ title: 'A' }, database);
    const b = await createNote({ title: 'B' }, database);
    const c = await createNote({ title: 'C' }, database);
    await toggleNotePin(c.id, database);
    const before = await database.notes.toArray();
    for (const ids of [[a.id], [a.id, b.id, c.id], [a.id, a.id], [a.id, b.id, 'missing']]) {
      await expect(reorderNormalNotes(ids, database)).rejects.toThrow('笔记顺序已变化');
    }
    expect(await database.notes.toArray()).toEqual(before);
  });

  it('软删除进入回收站并退出列表与置顶，恢复后取消置顶回到末尾', async () => {
    const a = await createNote({ title: 'A', content: '正文' }, database);
    const b = await createNote({ title: 'B' }, database);
    const pinned = await toggleNotePin(a.id, database);
    await softDeleteNote(a.id, database);
    expect(await getNote(a.id, database)).toBeNull();
    expect((await listNotes({}, database)).map((note) => note.title)).toEqual(['B']);
    const deleted = await listDeletedNotes(database);
    expect(deleted.map((note) => note.id)).toEqual([a.id]);
    expect(deleted[0]).toMatchObject({ isPinned: false, title: 'A', content: '正文' });
    expect(deleted[0]?.deletedAt).not.toBeNull();
    await expect(toggleNotePin(a.id, database)).rejects.toThrow('笔记不存在或已删除。');
    await expect(updateNote(a.id, { title: '偷偷修改' }, database)).rejects.toThrow(
      '笔记不存在或已删除。',
    );
    // 同一条重复删除保持幂等。
    await softDeleteNote(a.id, database);
    await restoreNote(a.id, database);
    expect(await getNote(a.id, database)).toMatchObject({
      title: 'A',
      content: '正文',
      isPinned: false,
      deletedAt: null,
    });
    expect((await listNotes({}, database)).map((note) => note.title)).toEqual(['B', 'A']);
    expect(await listDeletedNotes(database)).toEqual([]);
    expect(pinned.isPinned).toBe(true);
    expect(b.id).not.toBe(a.id);
  });

  it('只有回收站中的笔记能彻底删除；活动笔记和不存在 id 都不会被误删', async () => {
    const keep = await createNote({ title: '活动笔记' }, database);
    const remove = await createNote({ title: '待彻底删除' }, database);
    await softDeleteNote(remove.id, database);
    await expect(purgeNote(keep.id, database)).rejects.toThrow('只能彻底删除回收站中的笔记。');
    await purgeNote(remove.id, database);
    await purgeNote('missing', database);
    expect(await database.notes.toArray()).toEqual([keep]);
    // 活动笔记仍能正常编辑、置顶和恢复操作保持幂等。
    await restoreNote(keep.id, database);
    expect(await getNote(keep.id, database)).toMatchObject({ title: '活动笔记' });
    expect((await toggleNotePin(keep.id, database)).isPinned).toBe(true);
  });
});
