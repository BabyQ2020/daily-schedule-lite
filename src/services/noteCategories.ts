/** 自定义笔记分类的应用服务出口。 */
import type { WorkbenchDatabase } from '@/db/db';
import { db } from '@/db/db';
import type { NoteCategoryRecord } from '@/domain/notes';
import {
  createNoteCategory as createNoteCategoryIn,
  deleteNoteCategory as deleteNoteCategoryIn,
  listNoteCategories as listNoteCategoriesIn,
  renameNoteCategory as renameNoteCategoryIn,
} from '@/repositories/noteCategories';

export function listNoteCategories(
  database: WorkbenchDatabase = db,
): Promise<NoteCategoryRecord[]> {
  return listNoteCategoriesIn(database);
}

export function createNoteCategory(
  name: string,
  database: WorkbenchDatabase = db,
): Promise<NoteCategoryRecord> {
  return createNoteCategoryIn(name, database);
}

export function renameNoteCategory(
  id: string,
  name: string,
  database: WorkbenchDatabase = db,
): Promise<NoteCategoryRecord> {
  return renameNoteCategoryIn(id, name, database);
}

export function deleteNoteCategory(
  id: string,
  database: WorkbenchDatabase = db,
): Promise<{ movedNotes: number }> {
  return deleteNoteCategoryIn(id, database);
}
