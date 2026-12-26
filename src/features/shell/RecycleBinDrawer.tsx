import { useState } from 'react';

import { App, Button, Drawer, Empty, Popconfirm, Space, Table, Tabs } from 'antd';

import { resolveLongTaskLifecycle } from '@/domain/long-task-lifecycle';
import { noteCategoryName, type Note } from '@/domain/notes';
import type { Task } from '@/domain/types';
import { listNoteCategories } from '@/services/noteCategories';
import { listDeletedNotes, purgeNote, restoreNote } from '@/services/notes';
import type { LongTaskAggregate } from '@/services/long-tasks/service';
import { listDeleted, purge, restore } from '@/services/long-tasks/service';
import { listDeletedTasks, purgeTasks, restoreTasks } from '@/services/tasks/service';
import { useLiveQuery } from 'dexie-react-hooks';

const PAGE = { page: 1, pageSize: 100 } as const;

function TaskTab() {
  const { message } = App.useApp();
  const page = useLiveQuery(() => listDeletedTasks(PAGE), [], undefined);
  const [busy, setBusy] = useState(false);

  async function run(action: () => Promise<unknown>, ok: string) {
    setBusy(true);
    try {
      await action();
      message.success(ok);
    } catch (error) {
      message.error(error instanceof Error ? error.message : '操作失败。');
    } finally {
      setBusy(false);
    }
  }

  const rows = page?.items ?? [];

  return (
    <div className="recycle-panel">
      <p className="list-hint">普通任务删除后进这里；恢复后回到原来的计划日期。</p>
      {rows.length === 0 ? (
        <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="回收站里没有普通任务" />
      ) : (
        <Table<Task>
          rowKey="id"
          size="small"
          pagination={false}
          dataSource={rows}
          columns={[
            { title: '标题', dataIndex: 'title', ellipsis: true },
            {
              title: '计划日',
              dataIndex: 'planDate',
              width: 110,
              render: (value: string | null) => value ?? '—',
            },
            {
              title: '操作',
              width: 150,
              render: (_value, record) => (
                <Space size="small">
                  <Button
                    type="link"
                    size="small"
                    disabled={busy}
                    onClick={() =>
                      void run(() => restoreTasks([record.id]).then(() => undefined), '已恢复')
                    }
                  >
                    恢复
                  </Button>
                  <Popconfirm
                    title="彻底删除？"
                    description="无法撤销，相关日志会保留标题快照。"
                    okText="彻底删除"
                    cancelText="取消"
                    onConfirm={() =>
                      void run(() => purgeTasks([record.id]).then(() => undefined), '已彻底删除')
                    }
                  >
                    <Button type="link" size="small" danger disabled={busy}>
                      彻底删除
                    </Button>
                  </Popconfirm>
                </Space>
              ),
            },
          ]}
        />
      )}
    </div>
  );
}

function LongTaskTab() {
  const { message } = App.useApp();
  const page = useLiveQuery(() => listDeleted(PAGE), [], undefined);
  const [busy, setBusy] = useState(false);

  async function run(action: () => Promise<unknown>, ok: string) {
    setBusy(true);
    try {
      await action();
      message.success(ok);
    } catch (error) {
      message.error(error instanceof Error ? error.message : '操作失败。');
    } finally {
      setBusy(false);
    }
  }

  const rows: LongTaskAggregate[] = page?.items ?? [];

  return (
    <div className="recycle-panel">
      <p className="list-hint">
        项目删除后进这里；恢复后保持删除前的状态与日期，不会自动重新启用。
      </p>
      {rows.length === 0 ? (
        <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="回收站里没有项目" />
      ) : (
        <Table<LongTaskAggregate>
          rowKey={(row) => row.task.id}
          size="small"
          pagination={false}
          dataSource={rows}
          columns={[
            {
              title: '标题',
              ellipsis: true,
              render: (_value, row) => row.task.title,
            },
            {
              title: '状态',
              width: 130,
              render: (_value, row: LongTaskAggregate) => {
                const lifecycle = resolveLongTaskLifecycle(row.task);
                return (
                  <Space size={6}>
                    <span className={`lifecycle-status lifecycle-status--${lifecycle.status}`}>
                      {{ research: '预研', active: '启用', ended: '结束' }[lifecycle.status]}
                    </span>
                    {lifecycle.status === 'ended' && lifecycle.endedAt ? (
                      <span className="recycle-ended-date">{lifecycle.endedAt}</span>
                    ) : null}
                  </Space>
                );
              },
            },
            {
              title: '操作',
              width: 170,
              render: (_value, row) => (
                <Space size="small">
                  <Button
                    type="link"
                    size="small"
                    disabled={busy}
                    onClick={() =>
                      void run(
                        () => restore(row.task.id, { expectedUpdatedAt: row.task.updatedAt }),
                        '已恢复',
                      )
                    }
                  >
                    恢复
                  </Button>
                  <Popconfirm
                    title="彻底删除？"
                    description="彻底删除后无法恢复；关联的每日任务会保留，只解除所属项目。"
                    okText="彻底删除"
                    cancelText="取消"
                    onConfirm={() =>
                      void run(
                        () => purge(row.task.id, { expectedUpdatedAt: row.task.updatedAt }),
                        '已彻底删除',
                      )
                    }
                  >
                    <Button type="link" size="small" danger disabled={busy}>
                      彻底删除
                    </Button>
                  </Popconfirm>
                </Space>
              ),
            },
          ]}
        />
      )}
    </div>
  );
}

function NoteTab() {
  const { message } = App.useApp();
  const rows = useLiveQuery(() => listDeletedNotes(), []);
  const customCategories = useLiveQuery(() => listNoteCategories(), []) ?? [];
  const [busy, setBusy] = useState(false);

  async function run(action: () => Promise<unknown>, ok: string) {
    setBusy(true);
    try {
      await action();
      message.success(ok);
    } catch (error) {
      message.error(error instanceof Error ? error.message : '操作失败。');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="recycle-panel">
      <p className="list-hint">笔记删除后进这里；恢复后回到普通笔记末尾，不会改变置顶分组。</p>
      {rows === undefined ? null : rows.length === 0 ? (
        <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="回收站里没有笔记" />
      ) : (
        <Table<Note>
          rowKey="id"
          size="small"
          pagination={false}
          dataSource={rows}
          columns={[
            {
              title: '标题',
              ellipsis: true,
              render: (_value, record) => record.title || '无标题笔记',
            },
            {
              title: '分类',
              width: 88,
              render: (_value, record) => noteCategoryName(record.category, customCategories),
            },
            {
              title: '操作',
              width: 150,
              render: (_value, record) => (
                <Space size="small">
                  <Button
                    type="link"
                    size="small"
                    disabled={busy}
                    onClick={() => void run(() => restoreNote(record.id), '已恢复')}
                  >
                    恢复
                  </Button>
                  <Popconfirm
                    title="彻底删除？"
                    description="彻底删除后无法恢复。"
                    okText="彻底删除"
                    cancelText="取消"
                    onConfirm={() => void run(() => purgeNote(record.id), '已彻底删除')}
                  >
                    <Button type="link" size="small" danger disabled={busy}>
                      彻底删除
                    </Button>
                  </Popconfirm>
                </Space>
              ),
            },
          ]}
        />
      )}
    </div>
  );
}

/** 回收站抽屉：普通任务、项目与笔记三个页签。 */
export function RecycleBinDrawer({ open, onClose }: { open: boolean; onClose: () => void }) {
  return (
    <Drawer
      title="回收站"
      placement="right"
      width="min(94vw, 620px)"
      open={open}
      onClose={onClose}
      destroyOnHidden
    >
      <Tabs
        items={[
          { key: 'tasks', label: '普通任务', children: <TaskTab /> },
          { key: 'long', label: '项目', children: <LongTaskTab /> },
          { key: 'notes', label: '笔记', children: <NoteTab /> },
        ]}
      />
    </Drawer>
  );
}
