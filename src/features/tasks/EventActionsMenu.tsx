import { App, Button, Dropdown } from 'antd';

export interface EventActionsMenuProps {
  title: string;
  onEdit: () => void;
  /** 执行软删除；抛错时由菜单统一提示，保留原记录。 */
  onDelete: () => Promise<unknown>;
  onDeleted?: () => void;
  disabled?: boolean;
}

/**
 * 每日任务与长期任务共用的「编辑事件 / 删除事件」入口。
 * 只统一交互外壳，具体删除仍调用各自的数据服务，不混淆两种模型。
 */
export function EventActionsMenu({
  title,
  onEdit,
  onDelete,
  onDeleted,
  disabled = false,
}: EventActionsMenuProps) {
  const { message, modal } = App.useApp();

  function confirmDelete() {
    modal.confirm({
      title: '删除事件？',
      content: `将「${title}」移入回收站，可在顶栏「回收站」里恢复。`,
      okText: '删除',
      cancelText: '取消',
      okButtonProps: { danger: true },
      onOk: async () => {
        try {
          await onDelete();
          onDeleted?.();
          message.success('已移入回收站');
        } catch (error) {
          message.error(error instanceof Error ? error.message : '删除失败，请重试。');
          // 失败时关闭确认框，原记录保持不动；用户可以从同一菜单重试。
        }
      },
    });
  }

  return (
    <Dropdown
      trigger={['click']}
      disabled={disabled}
      menu={{
        items: [
          { key: 'edit', label: '编辑事件' },
          { key: 'delete', label: '删除事件', danger: true },
        ],
        onClick: ({ key }) => {
          if (key === 'edit') onEdit();
          else if (key === 'delete') confirmDelete();
        },
      }}
    >
      <Button type="text" size="small" aria-label="更多操作" disabled={disabled}>
        ⋯
      </Button>
    </Dropdown>
  );
}
