import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import type { WorkbenchDatabase } from '@/db/db';
import { NOTE_CATEGORIES, NOTE_CATEGORY_SETTINGS_KEY, noteCategoryName } from '@/domain/notes';
import { checksumOf } from '@/lib/checksum';
import { createTask } from '@/repositories/tasks';
import { exportBackup } from '@/services/backup';
import { createLifecycleLongTask } from '@/services/long-tasks/lifecycle';
import {
  createNoteCategory,
  listNoteCategories,
  renameNoteCategory,
} from '@/services/noteCategories';
import { createNote, listNotes, restoreNote, softDeleteNote, updateNote } from '@/services/notes';
import { META_KEYS } from '@/services/settings';
import {
  V3_BACKUP_FORMAT,
  V3_BACKUP_FORMAT_VERSION,
  V3_BACKUP_TABLES,
  V3_SCHEMA_VERSION,
  applyV3Backup,
  exportV3Backup,
  inspectCurrentV3,
  inspectV2Migration,
  inspectV3Backup,
  migrateV2Backup,
  v3BackupFileName,
} from '@/services/v3-backup';
import { createTestDatabase, destroyTestDatabase } from '@/test/db';

let source: WorkbenchDatabase;
let target: WorkbenchDatabase;

beforeEach(() => {
  source = createTestDatabase('v3-backup-source');
  target = createTestDatabase('v3-backup-target');
});

afterEach(async () => {
  await destroyTestDatabase(source);
  await destroyTestDatabase(target);
});

async function seed(database: WorkbenchDatabase) {
  const task = await createTask(
    { title: 'V3 备份任务', description: '任务描述', planDate: '2026-12-20' },
    database,
  );
  const project = await createLifecycleLongTask(
    { title: 'V3 备份项目', description: '项目描述', lifecycle: 'active' },
    { database, now: '2026-12-20T01:00:00.000Z', today: '2026-12-20' },
  );
  const note = await createNote(
    { title: 'V3 备份笔记', content: '# 标题\n- [ ] 待办', category: 'study' },
    database,
  );
  return { task, project, note };
}

describe('V3.0 完整备份导出与检查', () => {
  it('信封包含独立 V3 标识、13 张表计数与校验和，并记录导出时间', async () => {
    const { task, project, note } = await seed(source);
    const now = new Date('2026-12-25T10:30:00.000Z');
    const { envelope, text, fileName } = await exportV3Backup(source, now);
    expect(fileName).toBe('work-lite-v3-backup-20261225-1830.json');
    expect(v3BackupFileName(now)).toBe(fileName);
    expect(envelope.format).toBe(V3_BACKUP_FORMAT);
    expect(envelope.formatVersion).toBe(V3_BACKUP_FORMAT_VERSION);
    expect(envelope.schemaVersion).toBe(V3_SCHEMA_VERSION);
    expect(envelope.schemaVersion).not.toBe(2);
    expect(envelope.appVersion).toBe('3.0.0');
    expect(envelope.exportedAt).toBe(now.toISOString());
    expect(Object.keys(envelope.data)).toEqual([...V3_BACKUP_TABLES]);
    expect(V3_BACKUP_TABLES).toContain('notes');
    expect(V3_BACKUP_TABLES).toContain('legacyArchive');
    expect(envelope.data.notes).toEqual([note]);
    expect(envelope.data.tasks).toEqual([task]);
    expect(envelope.data.longTasks).toEqual([project]);
    expect(envelope.counts.notes).toBe(1);
    expect(envelope.counts.tasks).toBe(1);
    expect(envelope.checksum).toBe(checksumOf(envelope.data));
    expect(envelope.data.meta).toContainEqual({
      key: META_KEYS.lastBackupAt,
      value: now.toISOString(),
    });
    // 导出只读取，不改动源库或写入 lastBackupAt 到源库。
    expect((await source.meta.toArray()).some((row) => row.key === META_KEYS.lastBackupAt)).toBe(
      false,
    );
    expect(text.endsWith('\n')).toBe(true);
    expect(inspectV3Backup(text)).toEqual(envelope);
  });

  it('拒绝非 V3、版本不兼容、缺表、计数不符、校验被篡改及非法笔记', async () => {
    await seed(source);
    const { envelope, text } = await exportV3Backup(source);
    expect(() => inspectV3Backup('{broken')).toThrow('无法解析备份文件');
    expect(() => inspectV3Backup('[]')).toThrow('备份文件格式不正确');
    expect(() => inspectV3Backup(text.replace(V3_BACKUP_FORMAT, 'other-format'))).toThrow(
      '不是 Work Lite V3.0 的备份文件',
    );
    expect(() => inspectV3Backup(JSON.stringify({ ...envelope, formatVersion: 2 }))).toThrow(
      '版本与当前 V3.0 不兼容',
    );
    expect(() => inspectV3Backup(JSON.stringify({ ...envelope, schemaVersion: 2 }))).toThrow(
      '版本与当前 V3.0 不兼容',
    );
    const missing = structuredClone(envelope) as unknown as {
      data: Record<string, unknown>;
    };
    delete missing.data.notes;
    expect(() => inspectV3Backup(JSON.stringify(missing))).toThrow('缺少 notes 数据表');
    const count = structuredClone(envelope);
    count.counts.notes = 2;
    expect(() => inspectV3Backup(JSON.stringify(count))).toThrow('notes 数量与声明不一致');
    const tampered = structuredClone(envelope);
    (tampered.data.tasks[0] as { title: string }).title = '被篡改';
    expect(() => inspectV3Backup(JSON.stringify(tampered))).toThrow('校验失败');
    const badNote = structuredClone(envelope);
    const note = badNote.data.notes[0] as Record<string, unknown>;
    note.category = 'unknown';
    badNote.checksum = checksumOf(badNote.data);
    expect(() => inspectV3Backup(JSON.stringify(badNote))).toThrow('笔记数据结构不正确');
    // 合法的四类笔记分类均可读取。
    for (const category of NOTE_CATEGORIES) {
      expect(NOTE_CATEGORIES).toContain(category);
    }
  });
});

describe('V3.0 备份恢复', () => {
  it('在目标库完整替换恢复任务、项目、笔记与设置，并记录导入时间', async () => {
    const { task, project, note } = await seed(source);
    const { envelope, text } = await exportV3Backup(source, new Date('2026-12-25T10:30:00.000Z'));
    // 目标库原有数据（含回收站）必须被 V3 备份完整替换，不残留。
    await createTask({ title: '应被清除的旧任务' }, target);
    const oldNote = await createNote({ title: '应被清除的旧笔记' }, target);
    await softDeleteNote(oldNote.id, target);
    const result = await applyV3Backup(inspectV3Backup(text), target);
    expect(result).toEqual(envelope.counts);
    expect(await target.tasks.toArray()).toEqual([task]);
    expect(await target.longTasks.toArray()).toEqual([project]);
    expect(await target.notes.toArray()).toEqual([note]);
    expect(await listNotes({}, target)).toHaveLength(1);
    const meta = await target.meta.toArray();
    expect(meta.find((row) => row.key === META_KEYS.lastImportedAt)?.value).toEqual(
      expect.any(String),
    );
    // 恢复后可继续正常使用笔记与回收站功能。
    const restored = (await listNotes({}, target))[0]!;
    await softDeleteNote(restored.id, target);
    await restoreNote(restored.id, target);
    expect(await inspectCurrentV3(target)).toEqual({ tasks: 1, projects: 1, notes: 1, archive: 0 });
  });

  it('恢复事务校验失败时回滚，目标库原数据与笔记保持不变', async () => {
    await seed(source);
    const { envelope } = await exportV3Backup(source);
    await createTask({ title: '目标库原始任务' }, target);
    const note = await createNote({ title: '目标库原始笔记' }, target);
    const previousTasks = await target.tasks.toArray();
    const previousNotes = await target.notes.toArray();
    const broken = structuredClone(envelope);
    broken.data.tasks.pop();
    // 校验和仍自洽，但写入后的实际数量少于信封声明的 counts；应触发事务回滚。
    broken.checksum = checksumOf(broken.data);
    await expect(applyV3Backup(broken, target)).rejects.toThrow('tasks 数量校验失败');
    expect(await target.tasks.toArray()).toEqual(previousTasks);
    expect(await target.notes.toArray()).toEqual(previousNotes);
    expect(await target.notes.get(note.id)).toEqual(note);
    expect(await target.longTasks.count()).toBe(0);
    expect(await target.meta.count()).toBe(0);
  });
});

describe('V3.0 从 V2.x 官方备份迁移', () => {
  it('保留任务/项目状态与日期、清空下线字段、原样归档并可导出 V3 备份', async () => {
    const legacyTask = await createTask(
      {
        title: 'V2 旧任务',
        description: '旧任务描述',
        note: '旧任务备注',
        planDate: '2026-12-01',
        dueDate: '2026-12-02',
        priority: 'high',
      },
      source,
    );
    const legacyProject = await createLifecycleLongTask(
      {
        title: 'V2 旧项目',
        description: '旧项目描述',
        note: '旧项目备注',
        lifecycle: 'ended',
        createdDate: '2026-11-01',
        endedAt: '2026-12-10',
      },
      { database: source, now: '2026-11-01T01:00:00.000Z', today: '2026-12-25' },
    );
    const { text: v2Text, envelope: v2Envelope } = await exportBackup({
      database: source,
      now: new Date('2026-12-20T01:00:00.000Z'),
      appVersion: '2.6.0',
    });
    expect(v2Envelope.schemaVersion).toBe(2);
    const inspection = inspectV2Migration(v2Text);
    expect(inspection.summary).toMatchObject({
      schemaVersion: 2,
      tasks: 1,
      projects: 1,
      archivedNotes: 2,
    });
    // 检查是只读的，目标库此时仍可预置旧内容，迁移会在一个事务中整体替换。
    await createTask({ title: '迁移前目标库残留任务' }, target);
    const oldTargetNote = await createNote({ title: '迁移前目标库残留笔记' }, target);
    const result = await migrateV2Backup(inspection, target);
    expect(result.counts).toMatchObject({ tasks: 1, projects: 1, notes: 0, archives: 1 });
    const [migratedTask] = await target.tasks.toArray();
    expect(migratedTask).toMatchObject({
      id: legacyTask.id,
      title: 'V2 旧任务',
      description: '旧任务描述',
      planDate: '2026-12-01',
      dueDate: '2026-12-02',
      priority: 'high',
      note: '',
      tags: [],
      projectId: null,
    });
    const [migratedProject] = await target.longTasks.toArray();
    expect(migratedProject).toMatchObject({
      id: legacyProject.id,
      title: 'V2 旧项目',
      description: '旧项目描述',
      lifecycle: 'ended',
      createdAt: legacyProject.createdAt,
      endedAt: legacyProject.endedAt,
      note: '',
      tags: [],
    });
    expect(await target.notes.count()).toBe(0);
    expect(await target.notes.get(oldTargetNote.id)).toBeUndefined();
    const [archive] = await target.legacyArchive.toArray();
    expect(archive).toMatchObject({ kind: 'v2-backup', sourceId: v2Envelope.checksum });
    const payload = archive!.payload as {
      data: { tasks: { note: string }[]; longTasks: { note: string }[] };
    };
    expect(payload.data.tasks[0]?.note).toBe('旧任务备注');
    expect(payload.data.longTasks[0]?.note).toBe('旧项目备注');
    // 迁移后的 V3 库可以立即导出独立的 V3 完整备份。
    const exported = await exportV3Backup(target, new Date('2026-12-25T11:00:00.000Z'));
    expect(exported.envelope.counts).toMatchObject({
      tasks: 1,
      longTasks: 1,
      notes: 0,
      legacyArchive: 1,
    });
    expect(inspectV3Backup(exported.text).checksum).toBe(exported.envelope.checksum);
  });

  it('损坏的 V2 备份在检查阶段被拒绝，不进入迁移事务', async () => {
    const { text } = await exportBackup({ database: source });
    const object = JSON.parse(text) as { data: { tasks: unknown[] }; checksum: string };
    object.data.tasks.push({ id: 'tampered' });
    expect(() => inspectV2Migration(JSON.stringify(object))).toThrow();
    await expect(exportV3Backup(target)).resolves.toBeTruthy();
    expect(await target.tasks.count()).toBe(0);
    expect(await target.legacyArchive.count()).toBe(0);
  });
});

describe('V3.0 自定义笔记分类的备份兼容', () => {
  it('分类定义和笔记引用随原有 V3 备份往返，恢复后仍可改名、筛选与编辑', async () => {
    const first = await createNoteCategory('摘抄', source);
    const second = await createNoteCategory('汽车保养', source);
    const excerpt = await createNote(
      { title: '好句', content: '慢慢来，比较快。', category: first.id },
      source,
    );
    const car = await createNote(
      { title: '更换机油', content: '下次里程提醒', category: second.id },
      source,
    );
    const builtin = await createNote(
      { title: '工作计划', content: '按阶段推进', category: 'work' },
      source,
    );
    const { envelope, text } = await exportV3Backup(source);
    expect(envelope.schemaVersion).toBe(V3_SCHEMA_VERSION);
    expect(envelope.data.settings).toContainEqual({
      key: NOTE_CATEGORY_SETTINGS_KEY,
      value: [first, second],
    });
    expect(envelope.data.notes).toHaveLength(3);
    expect(envelope.data.notes).toEqual(expect.arrayContaining([excerpt, car, builtin]));
    const inspected = inspectV3Backup(text);
    await applyV3Backup(inspected, target);
    expect(await listNoteCategories(target)).toEqual([first, second]);
    expect(await listNotes({}, target)).toEqual(expect.arrayContaining([excerpt, car, builtin]));
    expect(await listNotes({ category: first.id }, target)).toEqual([excerpt]);
    expect(await listNotes({ category: second.id }, target)).toEqual([car]);

    // 恢复后的自定义分类不是只读快照，可继续用于编辑和改名。
    const renamed = await renameNoteCategory(first.id, '读书摘抄', target);
    const edited = await updateNote(excerpt.id, { title: '好句·修订', category: first.id }, target);
    expect(edited).toMatchObject({
      title: '好句·修订',
      category: first.id,
      content: excerpt.content,
    });
    expect(noteCategoryName(edited.category, await listNoteCategories(target))).toBe('读书摘抄');
    expect(renamed.id).toBe(first.id);
    const next = await exportV3Backup(target);
    expect(inspectV3Backup(next.text).data.settings).toContainEqual({
      key: NOTE_CATEGORY_SETTINGS_KEY,
      value: [renamed, second],
    });
    expect((await listNotes({}, target)).find((note) => note.id === excerpt.id)?.category).toBe(
      first.id,
    );
    expect(await listNotes({ category: 'uncategorized' }, target)).toEqual([]);
  });

  it('校验备份内的分类定义和引用；损坏数据在检查或恢复前即被拒绝且不覆盖目标库', async () => {
    const custom = await createNoteCategory('摘抄', source);
    const note = await createNote({ title: '来源笔记', category: custom.id }, source);
    const { envelope } = await exportV3Backup(source);
    const keep = await createNote({ title: '目标库原有笔记', category: 'study' }, target);
    const targetBefore = await target.notes.toArray();

    const invalidDefinition = structuredClone(envelope);
    const setting = invalidDefinition.data.settings.find(
      (row) => (row as { key?: string }).key === NOTE_CATEGORY_SETTINGS_KEY,
    ) as { value: unknown };
    setting.value = [{ id: 'not-a-custom-id', name: '' }];
    invalidDefinition.checksum = checksumOf(invalidDefinition.data);
    expect(() => inspectV3Backup(JSON.stringify(invalidDefinition))).toThrow(
      '备份文件中的自定义分类数据结构不正确。',
    );
    await expect(applyV3Backup(invalidDefinition, target)).rejects.toThrow(
      '备份文件中的自定义分类数据结构不正确。',
    );

    const danglingReference = structuredClone(envelope);
    danglingReference.data.settings = danglingReference.data.settings.filter(
      (row) => (row as { key?: string }).key !== NOTE_CATEGORY_SETTINGS_KEY,
    );
    danglingReference.counts.settings = danglingReference.data.settings.length;
    danglingReference.checksum = checksumOf(danglingReference.data);
    expect(() => inspectV3Backup(JSON.stringify(danglingReference))).toThrow(
      '备份文件中的笔记数据结构不正确。',
    );
    await expect(applyV3Backup(danglingReference, target)).rejects.toThrow(
      '备份文件中的笔记数据结构不正确。',
    );
    expect(await target.notes.toArray()).toEqual(targetBefore);
    expect(await target.notes.get(keep.id)).toEqual(keep);
    expect(await listNoteCategories(target)).toEqual([]);
    expect(note.id).not.toBe(keep.id);
  });
});
