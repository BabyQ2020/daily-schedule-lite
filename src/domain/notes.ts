export const NOTE_CATEGORIES = ['work', 'study', 'life', 'uncategorized'] as const;
export type BuiltinNoteCategory = (typeof NOTE_CATEGORIES)[number];
/** 内置分类 id 或自定义分类 id（`note-category_…`）。 */
export type NoteCategory = string;

export const NOTE_CATEGORY_LABELS: Record<BuiltinNoteCategory, string> = {
  work: '工作',
  study: '学习',
  life: '生活',
  uncategorized: '未分类',
};

/** 自定义分类保存在 settings 表的这个独立键中，不改表结构，也不触碰已有笔记。 */
export const NOTE_CATEGORY_SETTINGS_KEY = 'note-categories';
export const NOTE_CATEGORY_NAME_MAX_LENGTH = 20;

export interface NoteCategoryRecord {
  id: string;
  name: string;
  /** 自定义分类之间稳定的创建顺序；内置分类始终排在前面。 */
  sortOrder: number;
  createdAt: string;
  updatedAt: string;
}

/** 笔记是独立实体，没有任务状态，也不参与任务统计。 */
export interface Note {
  id: string;
  title: string;
  content: string;
  category: NoteCategory;
  isPinned: boolean;
  sortOrder: number;
  createdAt: string;
  updatedAt: string;
  deletedAt: string | null;
}

/** 迁移/导入时保留原始记录，废弃字段不静默丢失。 */
export interface LegacyArchiveRecord {
  id: string;
  kind: 'v2-backup' | 'legacy-data';
  sourceId: string;
  label: string;
  payload: unknown;
  archivedAt: string;
}

export type NoteDraft = Pick<Note, 'title' | 'content' | 'category'>;

export interface NoteSearchFilter {
  query: string;
  category: NoteCategory | 'all';
}

export function isNoteCategory(value: unknown): value is NoteCategory {
  return typeof value === 'string' && value.trim().length > 0;
}

export function isBuiltinNoteCategory(value: unknown): value is BuiltinNoteCategory {
  return typeof value === 'string' && (NOTE_CATEGORIES as readonly string[]).includes(value);
}

/** 分类名称只整理首尾与连续空白，其余字符原样保留。 */
export function normalizeNoteCategoryName(value: string): string {
  return value.trim().replace(/\s+/g, ' ');
}

function categoryNameKey(value: string): string {
  return normalizeNoteCategoryName(value).toLocaleLowerCase();
}

/**
 * 校验名称并返回用户可读错误；null 表示可以使用。
 * 内置分类的名称、id 以及筛选入口“全部”保留，避免出现两个看起来相同的分类。
 */
export function validateNoteCategoryName(
  value: string,
  existing: readonly NoteCategoryRecord[],
  excludeId?: string,
): string | null {
  const name = normalizeNoteCategoryName(value);
  if (!name) return '分类名称不能为空。';
  if (Array.from(name).length > NOTE_CATEGORY_NAME_MAX_LENGTH) {
    return `分类名称不能超过 ${NOTE_CATEGORY_NAME_MAX_LENGTH} 个字符。`;
  }
  const key = categoryNameKey(name);
  const reserved = new Set(
    [...Object.values(NOTE_CATEGORY_LABELS), ...NOTE_CATEGORIES, '全部', 'all'].map(
      categoryNameKey,
    ),
  );
  if (reserved.has(key)) return '分类名称与内置分类重复，请换一个名称。';
  if (existing.some((item) => item.id !== excludeId && categoryNameKey(item.name) === key)) {
    return '分类名称已存在，请换一个名称。';
  }
  return null;
}

export function sortNoteCategoryRecords(
  records: readonly NoteCategoryRecord[],
): NoteCategoryRecord[] {
  return [...records].sort(
    (a, b) =>
      a.sortOrder - b.sortOrder ||
      a.createdAt.localeCompare(b.createdAt) ||
      a.id.localeCompare(b.id),
  );
}

export function isCustomNoteCategoryId(rawId: string): boolean {
  return /^note-category_[A-Za-z0-9-]+$/.test(rawId);
}

/**
 * 解析 settings.value 中的自定义分类。返回 null 表示数据结构不可信；
 * 调用方在读取界面时可回退为空，在导入备份时必须拒绝继续。
 */
export function parseNoteCategoryRecords(value: unknown): NoteCategoryRecord[] | null {
  if (!Array.isArray(value)) return null;
  const records: NoteCategoryRecord[] = [];
  const ids = new Set<string>();
  const names = new Set<string>();
  for (const item of value) {
    if (typeof item !== 'object' || item === null || Array.isArray(item)) return null;
    const row = item as Record<string, unknown>;
    if (
      typeof row.id !== 'string' ||
      !isCustomNoteCategoryId(row.id) ||
      ids.has(row.id) ||
      typeof row.name !== 'string' ||
      typeof row.sortOrder !== 'number' ||
      !Number.isFinite(row.sortOrder) ||
      typeof row.createdAt !== 'string' ||
      typeof row.updatedAt !== 'string'
    ) {
      return null;
    }
    const name = normalizeNoteCategoryName(row.name);
    if (validateNoteCategoryName(name, records)) return null;
    if (names.has(categoryNameKey(name))) return null;
    ids.add(row.id);
    names.add(categoryNameKey(name));
    records.push({
      id: row.id,
      name,
      sortOrder: row.sortOrder,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
    });
  }
  return sortNoteCategoryRecords(records);
}

export function noteCategoryName(
  category: string,
  customCategories: readonly NoteCategoryRecord[],
): string {
  if (isBuiltinNoteCategory(category)) return NOTE_CATEGORY_LABELS[category];
  return (
    customCategories.find((item) => item.id === category)?.name ??
    NOTE_CATEGORY_LABELS.uncategorized
  );
}

export function emptyNoteDraft(): NoteDraft {
  return { title: '', content: '', category: 'uncategorized' };
}

/** 卡片摘要：保留自然换行，去掉清单/编号标记后截断。 */
export function noteExcerpt(content: string, max = 150): string {
  const text = content
    .split(/\r?\n/)
    .map((line) => line.replace(/^\s*(?:[-*]\s+\[[ xX]\]\s+|[-*]\s+|\d+[.)]\s+)/, '').trimEnd())
    .join('\n')
    .trim();
  return text.length > max ? `${text.slice(0, max).trimEnd()}…` : text;
}
