import type { Table } from 'dexie';

import { db, type WorkbenchDatabase } from '@/db/db';
import { isBuiltinNoteCategory, type Note, type NoteCategory } from '@/domain/notes';
import { createId } from '@/lib/id';
import { listNoteCategories } from '@/repositories/noteCategories';

function nowISO(): string {
  return new Date().toISOString();
}

/** 置顶组永远在前；组内按用户顺序，再按最近修改。 */
export function sortNotes(notes: readonly Note[]): Note[] {
  return [...notes].sort((a, b) => {
    if (a.isPinned !== b.isPinned) return a.isPinned ? -1 : 1;
    if (a.sortOrder !== b.sortOrder) return a.sortOrder - b.sortOrder;
    return b.updatedAt.localeCompare(a.updatedAt);
  });
}

export function filterNotes(
  notes: readonly Note[],
  query: string,
  category: NoteCategory | 'all',
): Note[] {
  const keyword = query.trim().toLocaleLowerCase();
  return notes.filter((note) => {
    if (category !== 'all' && note.category !== category) return false;
    if (!keyword) return true;
    return (
      note.title.toLocaleLowerCase().includes(keyword) ||
      note.content.toLocaleLowerCase().includes(keyword)
    );
  });
}

function activeNotes(table: Table<Note, string>): Promise<Note[]> {
  return table
    .filter((note) => note.deletedAt === null)
    .toArray()
    .then(sortNotes);
}

export async function listNotes(
  database: WorkbenchDatabase = db,
  options: { query?: string; category?: NoteCategory | 'all' } = {},
): Promise<Note[]> {
  return filterNotes(
    await activeNotes(database.notes),
    options.query ?? '',
    options.category ?? 'all',
  );
}

export async function listDeletedNotes(database: WorkbenchDatabase = db): Promise<Note[]> {
  return database.notes
    .filter((note) => note.deletedAt !== null)
    .toArray()
    .then((rows) => rows.sort((a, b) => (b.deletedAt ?? '').localeCompare(a.deletedAt ?? '')));
}

export async function getNote(
  id: string,
  database: WorkbenchDatabase = db,
): Promise<Note | undefined> {
  const note = await database.notes.get(id);
  return note && note.deletedAt === null ? note : undefined;
}

export async function createNote(
  draft: Partial<Pick<Note, 'title' | 'content' | 'category'>> = {},
  database: WorkbenchDatabase = db,
): Promise<Note> {
  return database.transaction('rw', database.notes, database.settings, async () => {
    const all = await database.notes.toArray();
    const maxOrder = all.reduce((max, note) => Math.max(max, note.sortOrder), -1);
    const now = nowISO();
    const category = draft.category ?? 'uncategorized';
    if (
      !isBuiltinNoteCategory(category) &&
      !(await listNoteCategories(database)).some((item) => item.id === category)
    ) {
      throw new Error('所选分类不存在或已被删除。');
    }
    const note: Note = {
      id: createId('note'),
      title: draft.title ?? '',
      content: draft.content ?? '',
      category,
      isPinned: false,
      sortOrder: maxOrder + 1,
      createdAt: now,
      updatedAt: now,
      deletedAt: null,
    };
    await database.notes.add(note);
    return note;
  });
}

export async function updateNote(
  id: string,
  patch: Partial<Pick<Note, 'title' | 'content' | 'category'>>,
  database: WorkbenchDatabase = db,
): Promise<Note> {
  return database.transaction('rw', database.notes, database.settings, async () => {
    const current = await database.notes.get(id);
    if (!current || current.deletedAt !== null) throw new Error('笔记不存在或已删除。');
    const { title, content, category } = patch;
    if (
      category !== undefined &&
      !isBuiltinNoteCategory(category) &&
      !(await listNoteCategories(database)).some((item) => item.id === category)
    ) {
      throw new Error('所选分类不存在或已被删除。');
    }
    const next: Note = {
      ...current,
      ...(title === undefined ? {} : { title }),
      ...(content === undefined ? {} : { content }),
      ...(category === undefined ? {} : { category }),
      updatedAt: nowISO(),
    };
    await database.notes.put(next);
    return next;
  });
}

/** 置顶笔记排在最前；取消置顶后回到普通笔记末尾。 */
export async function toggleNotePin(id: string, database: WorkbenchDatabase = db): Promise<Note> {
  return database.transaction('rw', database.notes, async () => {
    const current = await database.notes.get(id);
    if (!current || current.deletedAt !== null) throw new Error('笔记不存在或已删除。');
    const active = (await database.notes.toArray()).filter((note) => note.deletedAt === null);
    const normalOrders = active.filter((note) => !note.isPinned).map((note) => note.sortOrder);
    const next: Note = current.isPinned
      ? {
          ...current,
          isPinned: false,
          sortOrder: (normalOrders.length ? Math.max(...normalOrders) : 0) + 1,
          updatedAt: nowISO(),
        }
      : {
          ...current,
          isPinned: true,
          sortOrder: (normalOrders.length ? Math.min(...normalOrders) : 0) - 1,
          updatedAt: nowISO(),
        };
    await database.notes.put(next);
    return next;
  });
}

/**
 * 只调整普通笔记；置顶组顺序不受影响。传入顺序必须恰好包含全部普通笔记。
 * 一次事务写回，成功即持久化。
 */
export async function reorderNormalNotes(
  orderedIds: readonly string[],
  database: WorkbenchDatabase = db,
): Promise<void> {
  await database.transaction('rw', database.notes, async () => {
    const all = await database.notes.toArray();
    const normal = sortNotes(all.filter((note) => !note.isPinned && note.deletedAt === null));
    const expected = normal.map((note) => note.id).sort();
    const actual = [...orderedIds].sort();
    if (expected.length !== actual.length || expected.some((id, index) => id !== actual[index])) {
      throw new Error('笔记顺序已变化，请刷新后重试。');
    }
    const pinnedOrders = all
      .filter((note) => note.isPinned && note.deletedAt === null)
      .map((note) => note.sortOrder);
    const base = (pinnedOrders.length ? Math.max(0, ...pinnedOrders) : 0) + 1;
    await Promise.all(
      orderedIds.map((id, index) => database.notes.update(id, { sortOrder: base + index })),
    );
  });
}

export async function softDeleteNote(id: string, database: WorkbenchDatabase = db): Promise<void> {
  const now = nowISO();
  const current = await database.notes.get(id);
  if (!current) throw new Error('笔记不存在。');
  if (current.deletedAt !== null) return;
  await database.notes.update(id, { deletedAt: now, isPinned: false, updatedAt: now });
}

export async function restoreNote(id: string, database: WorkbenchDatabase = db): Promise<void> {
  await database.transaction('rw', database.notes, async () => {
    const current = await database.notes.get(id);
    if (!current) throw new Error('笔记不存在。');
    if (current.deletedAt === null) return;
    const all = await database.notes.toArray();
    const maxOrder = all
      .filter((note) => !note.isPinned && note.deletedAt === null)
      .reduce((max, note) => Math.max(max, note.sortOrder), 0);
    await database.notes.update(id, {
      deletedAt: null,
      isPinned: false,
      sortOrder: maxOrder + 1,
      updatedAt: nowISO(),
    });
  });
}

export async function purgeNote(id: string, database: WorkbenchDatabase = db): Promise<void> {
  const current = await database.notes.get(id);
  if (!current) return;
  if (current.deletedAt === null) throw new Error('只能彻底删除回收站中的笔记。');
  await database.notes.delete(id);
}
