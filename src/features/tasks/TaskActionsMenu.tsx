import type { Task } from '@/domain/types';
import { EventActionsMenu } from '@/features/tasks/EventActionsMenu';
import { softDeleteTasks } from '@/services/tasks/service';

export interface TaskActionsMenuProps {
  task: Pick<Task, 'id' | 'title'>;
  onEdit: () => void;
  onDeleted?: () => void;
  disabled?: boolean;
}

/**
 * 每日任务统一的「编辑事件 / 删除事件」入口。
 * 四个页面共用同一菜单与软删除逻辑；删除仍保留二次确认，进入回收站后可恢复。
 */
export function TaskActionsMenu({
  task,
  onEdit,
  onDeleted,
  disabled = false,
}: TaskActionsMenuProps) {
  return (
    <EventActionsMenu
      title={task.title}
      onEdit={onEdit}
      onDelete={() => softDeleteTasks([task.id])}
      onDeleted={onDeleted}
      disabled={disabled}
    />
  );
}
