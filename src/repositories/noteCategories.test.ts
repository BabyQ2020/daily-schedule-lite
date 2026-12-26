import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { createDatabase, type WorkbenchDatabase } from '@/db/db';
import { NOTE_CATEGORIES, NOTE_CATEGORY_SETTINGS_KEY, noteCategoryName } from '@/domain/notes';
import {
  createNoteCategory,
  deleteNoteCategory,
  listNoteCategories,
  renameNoteCategory,
} from '@/services/noteCategories';
import {
  createNote,
  filterNotes,
  getNote,
  listDeletedNotes,
  listNotes,
  toggleNotePin,
  updateNote,
} from '@/services/notes';
import { createTestDatabase, destroyTestDatabase } from '@/test/db';

let database: WorkbenchDatabase;

beforeEach(() => {
  database = createTestDatabase('note-categories');
});

afterEach(async () => {
  await destroyTestDatabase(database);
});

describe('V3 笔记自定义分类仓储', () => {
  it('新增时整理名称、按创建顺序追加，并拒绝空名、超长与重复名称', async () => {
    expect(await listNoteCategories(database)).toEqual([]);
    for (const invalid of ['', '   ', '\t\n']) {
      await expect(createNoteCategory(invalid, database)).rejects.toThrow('分类名称不能为空。');
    }
    await expect(createNoteCategory('一'.repeat(21), database)).rejects.toThrow(
      '分类名称不能超过 20 个字符。',
    );
    await expect(createNoteCategory('  工作  ', database)).rejects.toThrow(
      '分类名称与内置分类重复',
    );
    await expect(createNoteCategory('全部', database)).rejects.toThrow('分类名称与内置分类重复');
    expect(await database.settings.get(NOTE_CATEGORY_SETTINGS_KEY)).toBeUndefined();
    const nails = await createNoteCategory('  汽车\n保养  ', database);
    const reading = await createNoteCategory('摘抄', database);
    expect(nails).toMatchObject({ name: '汽车 保养', sortOrder: 0 });
    expect(reading).toMatchObject({ name: '摘抄', sortOrder: 1 });
    expect(nails.id).toMatch(/^note-category_[A-Za-z0-9-]+$/);
    expect(await listNoteCategories(database)).toEqual([nails, reading]);
    // 内置分类常量没有被修改，自定义分类单独存储。
    expect(NOTE_CATEGORIES).toEqual(['work', 'study', 'life', 'uncategorized']);
    await expect(createNoteCategory(' 汽车 保养 ', database)).rejects.toThrow('分类名称已存在');
    expect(await listNoteCategories(database)).toEqual([nails, reading]);
  });

  it('新分类立即可用于新建和编辑，改名只改分类记录，原笔记 ID 关联与正文不变', async () => {
    await createNoteCategory('摘抄', database);
    const custom = (await listNoteCategories(database))[0]!;
    const created = await createNote(
      {
        title: '好句',
        content: '# 摘抄\n- 慢慢来',
        category: custom.id,
      },
      database,
    );
    expect(created.category).toBe(custom.id);
    expect(await listNotes({ category: custom.id }, database)).toEqual([created]);
    await expect(createNote({ category: 'note-category_missing' }, database)).rejects.toThrow(
      '所选分类不存在或已被删除。',
    );
    await expect(
      updateNote(created.id, { category: 'note-category_missing' }, database),
    ).rejects.toThrow('所选分类不存在或已被删除。');
    const edited = await updateNote(
      created.id,
      { title: '好句·修订', content: '正文保留', category: custom.id },
      database,
    );
    expect(edited.category).toBe(custom.id);
    expect(noteCategoryName(edited.category, [custom])).toBe('摘抄');

    const renamed = await renameNoteCategory(custom.id, '  汽车保养  ', database);
    expect(renamed).toMatchObject({ id: custom.id, name: '汽车保养', sortOrder: custom.sortOrder });
    expect(await listNoteCategories(database)).toEqual([renamed]);
    const afterRename = await getNote(created.id, database);
    expect(afterRename?.category).toBe(custom.id);
    expect(afterRename).toMatchObject({ title: '好句·修订', content: '正文保留' });
    expect(noteCategoryName(afterRename!.category, await listNoteCategories(database))).toBe(
      '汽车保养',
    );
    expect(await listNotes({ category: renamed.id }, database)).toEqual([afterRename]);
    // 改名可以保留自己原来的名称，但不能与其他内置/自定义分类冲突。
    expect((await renameNoteCategory(custom.id, '汽车保养', database)).name).toBe('汽车保养');
    await createNoteCategory('做饭', database);
    await expect(renameNoteCategory(custom.id, '做饭', database)).rejects.toThrow('分类名称已存在');
    await expect(renameNoteCategory(custom.id, '学习', database)).rejects.toThrow(
      '分类名称与内置分类重复',
    );
    expect(await listNotes({ category: renamed.id }, database)).toHaveLength(1);
  });

  it('内置分类受保护：不能改名、删除或把未知分类写入笔记', async () => {
    const note = await createNote({ title: '原工作笔记', category: 'work' }, database);
    const beforeSettings = await database.settings.toArray();
    for (const id of NOTE_CATEGORIES) {
      await expect(renameNoteCategory(id, '新名字', database)).rejects.toThrow(
        '内置分类受保护，不能修改。',
      );
      await expect(deleteNoteCategory(id, database)).rejects.toThrow('内置分类受保护，不能删除。');
    }
    await expect(renameNoteCategory('note-category_missing', '新名字', database)).rejects.toThrow(
      '分类不存在或已被删除。',
    );
    await expect(deleteNoteCategory('note-category_missing', database)).rejects.toThrow(
      '分类不存在或已被删除。',
    );
    expect(await database.settings.toArray()).toEqual(beforeSettings);
    expect(await getNote(note.id, database)).toEqual(note);
  });

  it('删除分类时保留全部笔记，活动与回收站笔记原子归入未分类，其余分类不变', async () => {
    const custom = await createNoteCategory('摘抄', database);
    const other = await createNoteCategory('做饭', database);
    const active = await toggleNotePin(
      (
        await createNote(
          { title: '置顶摘抄', content: '第一行\n第二行', category: custom.id },
          database,
        )
      ).id,
      database,
    );
    const normal = await createNote(
      { title: '普通摘抄', content: '完整正文', category: custom.id },
      database,
    );
    const deleted = await createNote(
      { title: '回收站摘抄', content: '不能丢失', category: custom.id },
      database,
    );
    await database.notes.put({ ...deleted, deletedAt: '2026-12-20T00:00:00.000Z' });
    const otherNote = await createNote(
      { title: '做饭笔记', content: '保留分类', category: other.id },
      database,
    );
    const workNote = await createNote(
      { title: '工作笔记', content: '保留内置', category: 'work' },
      database,
    );
    const beforeDeleted = await listDeletedNotes(database);
    expect(beforeDeleted.map((note) => note.id)).toEqual([deleted.id]);

    const result = await deleteNoteCategory(custom.id, database);
    expect(result).toEqual({ movedNotes: 3 });
    expect(await listNoteCategories(database)).toEqual([other]);
    const activeAfter = await getNote(active.id, database);
    const normalAfter = await getNote(normal.id, database);
    expect(activeAfter).toMatchObject({
      id: active.id,
      title: '置顶摘抄',
      content: active.content,
      category: 'uncategorized',
      isPinned: true,
      sortOrder: active.sortOrder,
      createdAt: active.createdAt,
      deletedAt: null,
    });
    expect(normalAfter).toMatchObject({
      id: normal.id,
      title: '普通摘抄',
      content: '完整正文',
      category: 'uncategorized',
      isPinned: false,
      sortOrder: normal.sortOrder,
      createdAt: normal.createdAt,
      deletedAt: null,
    });
    expect(await listDeletedNotes(database)).toEqual([
      expect.objectContaining({
        id: deleted.id,
        title: '回收站摘抄',
        content: '不能丢失',
        category: 'uncategorized',
        deletedAt: '2026-12-20T00:00:00.000Z',
      }),
    ]);
    expect((await getNote(otherNote.id, database))?.category).toBe(other.id);
    expect((await getNote(workNote.id, database))?.category).toBe('work');
    expect(await database.notes.count()).toBe(5);
    const allNotes = await listNotes({}, database);
    expect(
      filterNotes(allNotes, '', 'uncategorized')
        .map((note) => note.title)
        .sort(),
    ).toEqual(['普通摘抄', '置顶摘抄'].sort());
    expect(allNotes.map((note) => note.title)).not.toContain('回收站摘抄');
    await expect(updateNote(active.id, { category: custom.id }, database)).rejects.toThrow(
      '所选分类不存在或已被删除。',
    );
    const edited = await updateNote(active.id, { title: '删除后仍可编辑' }, database);
    expect(edited).toMatchObject({ title: '删除后仍可编辑', category: 'uncategorized' });

    await deleteNoteCategory(other.id, database);
    expect(await listNoteCategories(database)).toEqual([]);
    expect(await database.settings.get(NOTE_CATEGORY_SETTINGS_KEY)).toBeUndefined();
    expect(await database.notes.count()).toBe(5);
  });

  it('关闭并重新打开同一 IndexedDB 后自定义分类和笔记关联仍然存在', async () => {
    const name = database.name;
    const custom = await createNoteCategory('做饭', database);
    const note = await createNote({ title: '番茄炒蛋', category: custom.id }, database);
    database.close();
    database = createDatabase(name);
    expect(await listNoteCategories(database)).toEqual([custom]);
    expect((await getNote(note.id, database))?.category).toBe(custom.id);
    await renameNoteCategory(custom.id, '家常菜', database);
    database.close();
    database = createDatabase(name);
    expect((await listNoteCategories(database))[0]).toMatchObject({ name: '家常菜' });
    expect((await getNote(note.id, database))?.category).toBe(custom.id);
  });
});
