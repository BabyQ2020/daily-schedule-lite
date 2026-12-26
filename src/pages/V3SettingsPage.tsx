import { useRef, useState } from 'react';

import {
  CloudDownloadOutlined,
  DatabaseOutlined,
  MoonOutlined,
  SafetyCertificateOutlined,
  SunOutlined,
  SwapOutlined,
} from '@ant-design/icons';
import { App, Button, Card, Descriptions, Spin, Tag } from 'antd';
import { useLiveQuery } from 'dexie-react-hooks';

import { PageContainer } from '@/components/PageContainer';
import type { ThemePreference } from '@/domain/types';
import { downloadTextFile } from '@/lib/download';
import {
  applyV3Backup,
  exportV3Backup,
  inspectCurrentV3,
  inspectV2Migration,
  inspectV3Backup,
  migrateV2Backup,
  type V2MigrationInspection,
} from '@/services/v3-backup';
import {
  getLastBackupAt,
  loadSettings,
  markBackupCompleted,
  saveSettings,
} from '@/services/settings';

function formatDateTime(value: string | null | undefined): string {
  if (!value) return '尚无记录';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '尚无记录';
  return date.toLocaleString('zh-CN', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : '文件无法读取，请检查后重试。';
}

/** V3.0 设置：只保留外观、完整备份恢复、V2 数据迁移与本机状态。 */
export function V3SettingsPage() {
  const { modal, message } = App.useApp();
  const settings = useLiveQuery(() => loadSettings(), []);
  const stats = useLiveQuery(() => inspectCurrentV3(), []);
  const lastBackup = useLiveQuery(() => getLastBackupAt(), [], null);
  const v3Input = useRef<HTMLInputElement>(null);
  const v2Input = useRef<HTMLInputElement>(null);
  const [exporting, setExporting] = useState(false);
  const [pendingMigration, setPendingMigration] = useState<V2MigrationInspection | null>(null);
  const [migrating, setMigrating] = useState(false);

  async function chooseTheme(theme: ThemePreference) {
    await saveSettings({ theme });
    message.success(theme === 'dark' ? '已切换为深色' : '已切换为浅色');
  }

  async function handleExport() {
    if (exporting) return;
    setExporting(true);
    try {
      const { envelope, text, fileName } = await exportV3Backup();
      downloadTextFile(text, fileName, 'application/json;charset=utf-8');
      await markBackupCompleted(envelope.exportedAt);
      message.success('完整备份已导出');
    } catch (error) {
      message.error(`导出失败：${errorMessage(error)}`);
    } finally {
      setExporting(false);
    }
  }

  async function handleV3File(file: File | undefined) {
    if (!file) return;
    try {
      const envelope = inspectV3Backup(await file.text());
      const counts = envelope.counts;
      modal.confirm({
        title: '恢复 V3 完整备份？',
        width: 540,
        okText: '恢复并覆盖',
        okButtonProps: { danger: true },
        cancelText: '取消',
        content: (
          <div className="settings-copy">
            <p>
              备份时间：{formatDateTime(envelope.exportedAt)}。恢复会<b>完整替换</b>当前 V3
              数据，不影响其他应用或旧 V2 数据库。
            </p>
            <p>
              包含 {counts.tasks} 条任务、{counts.longTasks} 个项目、{counts.notes} 条笔记、
              {counts.legacyArchive} 条历史归档。
            </p>
          </div>
        ),
        centered: true,
        onOk: async () => {
          await applyV3Backup(envelope);
          message.success('备份已恢复');
        },
      });
    } catch (error) {
      modal.error({ title: '不能恢复这份备份', content: errorMessage(error), centered: true });
    }
  }

  async function handleV2File(file: File | undefined) {
    if (!file) return;
    try {
      setPendingMigration(inspectV2Migration(await file.text()));
    } catch (error) {
      modal.error({ title: '不能导入 V2.x 备份', content: errorMessage(error), centered: true });
    }
  }

  async function confirmMigration() {
    if (!pendingMigration || migrating) return;
    setMigrating(true);
    try {
      const result = await migrateV2Backup(pendingMigration);
      setPendingMigration(null);
      message.success(`已迁移 ${result.counts.tasks} 条任务、${result.counts.projects} 个项目`);
    } catch (error) {
      message.error(`迁移失败：${errorMessage(error)}`);
    } finally {
      setMigrating(false);
    }
  }

  const themePreference: ThemePreference = settings?.theme ?? 'light';
  const migration = pendingMigration?.summary;

  return (
    <PageContainer title="设置" description="外观与数据都只保存在本机。这里没有账号、同步或遥测。">
      <div className="settings-v3">
        <Card
          className="settings-card settings-card--appearance"
          title={
            <span className="settings-card__title">
              <SunOutlined aria-hidden="true" /> 外观
            </span>
          }
        >
          <p className="settings-description">
            默认使用浅色主题；可切换为深色，选择会立即应用并记住。
          </p>
          {settings ? (
            <div className="theme-choices" role="group" aria-label="外观主题">
              <button
                type="button"
                className={`theme-choice${themePreference === 'light' ? ' is-active' : ''}`}
                aria-pressed={themePreference === 'light'}
                onClick={() => void chooseTheme('light')}
              >
                <span
                  className="theme-choice__preview theme-choice__preview--light"
                  aria-hidden="true"
                >
                  <span />
                  <span />
                  <span />
                </span>
                <span className="theme-choice__label">
                  <SunOutlined aria-hidden="true" /> 浅色
                </span>
                <span className="theme-choice__hint">明亮、清晰的默认外观</span>
              </button>
              <button
                type="button"
                className={`theme-choice theme-choice--dark${themePreference === 'dark' ? ' is-active' : ''}`}
                aria-pressed={themePreference === 'dark'}
                onClick={() => void chooseTheme('dark')}
              >
                <span
                  className="theme-choice__preview theme-choice__preview--dark"
                  aria-hidden="true"
                >
                  <span />
                  <span />
                  <span />
                </span>
                <span className="theme-choice__label">
                  <MoonOutlined aria-hidden="true" /> 深色
                </span>
                <span className="theme-choice__hint">夜间更柔和的低亮度外观</span>
              </button>
            </div>
          ) : (
            <Spin />
          )}
        </Card>

        <Card
          className="settings-card"
          title={
            <span className="settings-card__title">
              <SafetyCertificateOutlined aria-hidden="true" /> 完整备份与恢复
            </span>
          }
        >
          <p className="settings-description">
            V3 备份是一个可离线保存的 JSON
            文件，包含任务、项目、笔记、设置与旧数据归档。导出不会上传文件。
          </p>
          <p className="settings-last-backup">最近导出：{formatDateTime(lastBackup)}</p>
          <div className="settings-actions">
            <Button
              type="primary"
              icon={<CloudDownloadOutlined />}
              loading={exporting}
              onClick={() => void handleExport()}
            >
              导出 V3 完整备份
            </Button>
            <Button icon={<DatabaseOutlined />} onClick={() => v3Input.current?.click()}>
              恢复 V3 备份
            </Button>
            <input
              ref={v3Input}
              type="file"
              accept="application/json,.json"
              hidden
              aria-label="选择 V3 备份文件"
              onChange={(event) => {
                void handleV3File(event.target.files?.[0]);
                event.target.value = '';
              }}
            />
          </div>
        </Card>

        <Card
          className="settings-card"
          title={
            <span className="settings-card__title">
              <SwapOutlined aria-hidden="true" /> 从 V2.x 旧备份迁移
            </span>
          }
        >
          <p className="settings-description">
            支持导入旧版导出的官方 JSON 备份（schema 1 或
            2）。先校验并展示迁移摘要，由你确认后才写入。
            旧任务、项目进度与关系保留；备注、标签、日志、报告及旧规则原样保存在“历史归档”中，不参与新的
            V3 界面。
          </p>
          <div className="settings-actions">
            <Button icon={<DatabaseOutlined />} onClick={() => v2Input.current?.click()}>
              选择 V2.x 旧备份…
            </Button>
            <input
              ref={v2Input}
              type="file"
              accept="application/json,.json"
              hidden
              aria-label="选择 V2 备份文件"
              onChange={(event) => {
                void handleV2File(event.target.files?.[0]);
                event.target.value = '';
              }}
            />
          </div>
        </Card>

        <Card
          className="settings-card"
          title={
            <span className="settings-card__title">
              <DatabaseOutlined aria-hidden="true" /> 本机数据
            </span>
          }
        >
          {stats ? (
            <Descriptions column={2} size="small">
              <Descriptions.Item label="每日任务">{stats.tasks}</Descriptions.Item>
              <Descriptions.Item label="项目">{stats.projects}</Descriptions.Item>
              <Descriptions.Item label="笔记">{stats.notes}</Descriptions.Item>
              <Descriptions.Item label="历史归档">{stats.archive}</Descriptions.Item>
            </Descriptions>
          ) : (
            <Spin />
          )}
          <p className="settings-footnote">
            <Tag bordered={false}>独立数据库</Tag>
            IndexedDB <code>work-lite-v3</code>，与旧版数据分开存放；升级不会自动改写旧版数据。
          </p>
        </Card>
      </div>

      {migration ? (
        <div className="settings-migration-panel" aria-label="V2 迁移确认">
          <div className="settings-migration-panel__head">
            <div>
              <h2>确认从 V2.x 迁移？</h2>
              <p>
                校验通过 · schema {migration.schemaVersion} · 导出于{' '}
                {formatDateTime(migration.exportedAt)}
              </p>
            </div>
            <Button onClick={() => setPendingMigration(null)} disabled={migrating}>
              取消
            </Button>
          </div>
          <div className="settings-migration-stats">
            <span>
              <b>{migration.tasks}</b> 条任务
            </span>
            <span>
              <b>{migration.doing}</b> 条进行中
            </span>
            <span>
              <b>{migration.done}</b> 条已完成（{migration.withCompletedAt} 条有完成日期）
            </span>
            <span>
              <b>{migration.projects}</b> 个项目
            </span>
            <span>
              <b>{migration.linkedTasks}</b> 条已关联项目的任务
            </span>
            <span>
              <b>{migration.recycledTasks}</b> 条回收站任务
            </span>
            <span>
              <b>{migration.recycledProjects}</b> 个回收站项目
            </span>
            <span>
              <b>{migration.rules}</b> 条旧规则
            </span>
            <span>
              <b>{migration.exceptions}</b> 条例外记录
            </span>
            <span>
              <b>{migration.archivedNotes}</b> 条旧备注原文
            </span>
            <span>
              <b>{migration.tags}</b> 个标签
            </span>
            <span>
              <b>{migration.logs}</b> 篇旧日志
            </span>
            <span>
              <b>{migration.reports}</b> 份旧报告
            </span>
            <span>
              <b>{migration.reportTemplates}</b> 个报告模板
            </span>
          </div>
          <p className="settings-migration-warning">
            迁移会<b>替换当前 V3 数据库中的任务、项目、笔记和归档</b>，不会修改旧 V2
            数据库。任务保留标题、日期、状态与项目关联，旧备注/标签从界面隐藏并完整归档；笔记模块从
            0 条开始。整个写入在一个事务中完成，失败会自动回滚。
          </p>
          <div className="settings-actions">
            <Button
              type="primary"
              danger
              loading={migrating}
              onClick={() => void confirmMigration()}
            >
              确认迁移并覆盖当前 V3 数据
            </Button>
            <Button onClick={() => setPendingMigration(null)} disabled={migrating}>
              先不迁移
            </Button>
          </div>
        </div>
      ) : null}
    </PageContainer>
  );
}
