/**
 * 笔记应用服务出口。
 * 页面与回收站只依赖 services 层，笔记的数据访问留在 repositories。
 */
import type { WorkbenchDatabase } from '@/db/db';
import { db } from '@/db/db';
import type { Note, NoteCategory } from '@/domain/notes';
import {
  createNote as createNoteIn,
  listDeletedNotes as listDeletedNotesIn,
  listNotes as listNotesIn,
  getNote as getNoteIn,
  purgeNote as purgeNoteIn,
  reorderNormalNotes as reorderNormalNotesIn,
  restoreNote as restoreNoteIn,
  softDeleteNote as softDeleteNoteIn,
  toggleNotePin as toggleNotePinIn,
  updateNote as updateNoteIn,
} from '@/repositories/notes';

export { filterNotes, sortNotes } from '@/repositories/notes';

/** 页面可按关键字与分类组合查询；默认使用 V3 正式数据库。 */
export function listNotes(
  options: { query?: string; category?: NoteCategory | 'all' } = {},
  database: WorkbenchDatabase = db,
): Promise<Note[]> {
  return listNotesIn(database, options);
}

/** 仅返回未删除的笔记；不存在或已移入回收站时返回 null，便于页面显示缺省状态。 */
export async function getNote(id: string, database: WorkbenchDatabase = db): Promise<Note | null> {
  return (await getNoteIn(id, database)) ?? null;
}

export function createNote(
  draft: Partial<Pick<Note, 'title' | 'content' | 'category'>> = {},
  database: WorkbenchDatabase = db,
): Promise<Note> {
  return createNoteIn(draft, database);
}

export function updateNote(
  id: string,
  patch: Partial<Pick<Note, 'title' | 'content' | 'category'>>,
  database: WorkbenchDatabase = db,
): Promise<Note> {
  return updateNoteIn(id, patch, database);
}

export function toggleNotePin(id: string, database: WorkbenchDatabase = db): Promise<Note> {
  return toggleNotePinIn(id, database);
}

export function reorderNormalNotes(
  orderedIds: readonly string[],
  database: WorkbenchDatabase = db,
): Promise<void> {
  return reorderNormalNotesIn(orderedIds, database);
}

export function listDeletedNotes(database: WorkbenchDatabase = db): Promise<Note[]> {
  return listDeletedNotesIn(database);
}

export function softDeleteNote(id: string, database: WorkbenchDatabase = db): Promise<void> {
  return softDeleteNoteIn(id, database);
}

export function restoreNote(id: string, database: WorkbenchDatabase = db): Promise<void> {
  return restoreNoteIn(id, database);
}

export function purgeNote(id: string, database: WorkbenchDatabase = db): Promise<void> {
  return purgeNoteIn(id, database);
}
