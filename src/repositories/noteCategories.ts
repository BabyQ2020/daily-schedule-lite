import { db, type WorkbenchDatabase } from '@/db/db';
import {
  NOTE_CATEGORY_SETTINGS_KEY,
  isBuiltinNoteCategory,
  normalizeNoteCategoryName,
  parseNoteCategoryRecords,
  sortNoteCategoryRecords,
  validateNoteCategoryName,
  type NoteCategoryRecord,
} from '@/domain/notes';
import { createId } from '@/lib/id';

function nowISO(): string {
  return new Date().toISOString();
}

function storedRecords(value: unknown): NoteCategoryRecord[] {
  // 设置损坏时界面回退为“仅内置分类”；笔记本身不受影响。
  return parseNoteCategoryRecords(value) ?? [];
}

/** 自定义分类列表，按创建顺序排列（内置分类始终由领域常量单独列出）。 */
export async function listNoteCategories(
  database: WorkbenchDatabase = db,
): Promise<NoteCategoryRecord[]> {
  const row = await database.settings.get(NOTE_CATEGORY_SETTINGS_KEY);
  return sortNoteCategoryRecords(storedRecords(row?.value));
}

export async function createNoteCategory(
  rawName: string,
  database: WorkbenchDatabase = db,
): Promise<NoteCategoryRecord> {
  return database.transaction('rw', database.settings, async () => {
    const existing = storedRecords(
      (await database.settings.get(NOTE_CATEGORY_SETTINGS_KEY))?.value,
    );
    const error = validateNoteCategoryName(rawName, existing);
    if (error) throw new Error(error);
    const now = nowISO();
    const record: NoteCategoryRecord = {
      id: createId('note-category'),
      name: normalizeNoteCategoryName(rawName),
      sortOrder: existing.reduce((max, item) => Math.max(max, item.sortOrder), -1) + 1,
      createdAt: now,
      updatedAt: now,
    };
    await database.settings.put({
      key: NOTE_CATEGORY_SETTINGS_KEY,
      value: [...existing, record],
    });
    return record;
  });
}

export async function renameNoteCategory(
  id: string,
  rawName: string,
  database: WorkbenchDatabase = db,
): Promise<NoteCategoryRecord> {
  if (isBuiltinNoteCategory(id)) throw new Error('内置分类受保护，不能修改。');
  return database.transaction('rw', database.settings, async () => {
    const existing = storedRecords(
      (await database.settings.get(NOTE_CATEGORY_SETTINGS_KEY))?.value,
    );
    const current = existing.find((item) => item.id === id);
    if (!current) throw new Error('分类不存在或已被删除。');
    const error = validateNoteCategoryName(rawName, existing, id);
    if (error) throw new Error(error);
    const next: NoteCategoryRecord = {
      ...current,
      name: normalizeNoteCategoryName(rawName),
      updatedAt: nowISO(),
    };
    await database.settings.put({
      key: NOTE_CATEGORY_SETTINGS_KEY,
      value: existing.map((item) => (item.id === id ? next : item)),
    });
    return next;
  });
}

/**
 * 删除自定义分类并把全部引用（含回收站笔记）原子地归入未分类。
 * 只改笔记的 category，不清空标题、正文、排序或任何其它字段。
 */
export async function deleteNoteCategory(
  id: string,
  database: WorkbenchDatabase = db,
): Promise<{ movedNotes: number }> {
  if (isBuiltinNoteCategory(id)) throw new Error('内置分类受保护，不能删除。');
  return database.transaction('rw', database.settings, database.notes, async () => {
    const existing = storedRecords(
      (await database.settings.get(NOTE_CATEGORY_SETTINGS_KEY))?.value,
    );
    if (!existing.some((item) => item.id === id)) {
      throw new Error('分类不存在或已被删除。');
    }
    const remaining = existing.filter((item) => item.id !== id);
    if (remaining.length) {
      await database.settings.put({
        key: NOTE_CATEGORY_SETTINGS_KEY,
        value: remaining,
      });
    } else {
      await database.settings.delete(NOTE_CATEGORY_SETTINGS_KEY);
    }
    const now = nowISO();
    const affected = await database.notes.where('category').equals(id).toArray();
    if (affected.length) {
      await database.notes.bulkPut(
        affected.map((note) => ({
          ...note,
          category: 'uncategorized',
          updatedAt: now,
        })),
      );
    }
    return { movedNotes: affected.length };
  });
}
