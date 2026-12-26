import { db, type WorkbenchDatabase } from '@/db/db';
import type { Id, Task, TaskStatus } from '@/domain/types';
import { nowISOString } from '@/lib/clock';
import { isValidISODate, toISODate, type ISODate } from '@/lib/period';
import {
  DEFAULT_TASK_SORT,
  archiveTasks as archiveTaskRecords,
  createTask as createTaskRecord,
  deleteTasks as deleteTaskRecords,
  getTask as getTaskRecord,
  listTasks as listTaskRecords,
  purgeTasks as purgeTaskRecords,
  queryTasks as queryTaskRecords,
  restoreDeletedTasks as restoreDeletedTaskRecords,
  restoreTasks as unarchiveTaskRecords,
  setTaskStatus as setTaskStatusRecord,
  softDeleteTasks as softDeleteTaskRecords,
  updateTask as updateTaskRecord,
  type DeleteTasksResult,
  type TaskCreateInput,
  type TaskFilter,
  type TaskSort,
  type TaskSortKey,
  type TaskUpdateInput,
} from '@/repositories/tasks';
import type { PageRequest, PagedResult } from '@/repositories/shared';

/**
 * 普通任务应用服务。
 *
 * 页面与特性层只依赖本模块：CRUD 直通函数在这里集中导出，
 * 软删除/回收站语义在本层注入时钟与默认分页，事务与引用清理仍在 Repository。
 */

export interface TaskServiceDeps {
  database?: WorkbenchDatabase;
  /** 测试注入：ISO 时间戳。 */
  now?: string;
}

interface ResolvedDeps {
  database: WorkbenchDatabase;
  now: string;
}

function resolveDeps(deps: TaskServiceDeps = {}): ResolvedDeps {
  return {
    database: deps.database ?? db,
    now: deps.now ?? nowISOString(),
  };
}

/* ------------------------------------------------------------------ *
 * CRUD（直通）
 * ------------------------------------------------------------------ */

export const createTask = createTaskRecord;
export const getTask = getTaskRecord;
export const updateTask = updateTaskRecord;
export const queryTasks = queryTaskRecords;
export const setTaskStatus = setTaskStatusRecord;
export const archiveTasks = archiveTaskRecords;
export const deleteTasks = deleteTaskRecords;

/** 取消归档（与回收站「恢复」不是一回事，单独命名避免误用）。 */
export const unarchiveTasks = unarchiveTaskRecords;

export { DEFAULT_TASK_SORT };
export type { TaskCreateInput, TaskFilter, TaskSort, TaskSortKey, TaskUpdateInput };

/**
 * 状态分类页读取用：某个状态下的全部普通任务（未归档、未删除、不限计划日期）。
 *
 * 复用仓储已有的列表查询，不新增索引、表或持久化字段；排序由页面按
 * 「计划日期升序 → 同日创建时间升序 → id」在内存中完成。
 */
export async function listTasksByStatus(
  status: TaskStatus,
  deps: TaskServiceDeps = {},
): Promise<Task[]> {
  const { database } = resolveDeps(deps);
  return listTaskRecords({ status, archived: 'active', deletion: 'active' }, database);
}

export interface TaskStatusChange {
  id: Id;
  status: TaskStatus;
  /** V2.4：完成时用户选择的实际完成日期；不传则沿用仓储对旧调用的兼容行为。 */
  completedAt?: string | null;
}

/**
 * 状态分类页离开时批量应用待提交的状态修改。
 *
 * 整个批次在同一个 rw 事务内、逐条复用 updateTask 的读-算-写逻辑：
 * - 提交 status 与显式选择的 completedAt（以及由仓储维护的 updatedAt）；
 * - 任一任务更新失败（例如已被删除）时整批回滚，调用方保留待应用队列；
 * - 同一 id 出现多次时只保留最后一次选择。
 */
export async function applyTaskStatusChanges(
  changes: readonly TaskStatusChange[],
  deps: TaskServiceDeps = {},
): Promise<Task[]> {
  if (changes.length === 0) return [];
  const { database, now } = resolveDeps(deps);
  const finalByTask = new Map<Id, TaskStatusChange>();
  for (const change of changes) {
    finalByTask.set(change.id, change);
  }

  return database.transaction('rw', database.tasks, async () => {
    const updated: Task[] = [];
    for (const change of finalByTask.values()) {
      updated.push(
        await updateTaskRecord(
          change.id,
          {
            status: change.status,
            ...(change.completedAt !== undefined ? { completedAt: change.completedAt } : {}),
            now,
          },
          database,
        ),
      );
    }
    return updated;
  });
}

/* ------------------------------------------------------------------ *
 * 软删除 / 回收站
 * ------------------------------------------------------------------ */

/** 软删除：进回收站，保留计划勾选与日志关联（彻底删除时才清理）。 */
export async function softDeleteTasks(
  ids: readonly string[],
  deps: TaskServiceDeps = {},
): Promise<number> {
  const { database, now } = resolveDeps(deps);
  return softDeleteTaskRecords(ids, { now }, database);
}

/** 恢复：只清 `deletedAt`，保留 `archivedAt`。 */
export async function restoreTasks(
  ids: readonly string[],
  deps: TaskServiceDeps = {},
): Promise<number> {
  const { database, now } = resolveDeps(deps);
  return restoreDeletedTaskRecords(ids, { now }, database);
}

/** 彻底删除：物理删除并摘除计划勾选、日志任务关联（保留标题快照）。 */
export async function purgeTasks(
  ids: readonly string[],
  deps: TaskServiceDeps = {},
): Promise<DeleteTasksResult> {
  const { database } = resolveDeps(deps);
  return purgeTaskRecords(ids, database);
}

/** 回收站列表：只列已软删除的任务，按更新时间倒序。 */
export async function listDeletedTasks(
  page: PageRequest = {},
  deps: TaskServiceDeps = {},
): Promise<PagedResult<Task>> {
  const { database } = resolveDeps(deps);
  // 回收站要显示「删除前已归档」的任务，因此归档维度必须放开为 all。
  return queryTaskRecords(
    { deletion: 'deleted', archived: 'all' },
    DEFAULT_TASK_SORT,
    page,
    database,
  );
}

export interface AutoStartDueTodoTasksOptions extends TaskServiceDeps {
  /** 测试注入：系统本地日期 YYYY-MM-DD；缺省取本机当前日期。 */
  today?: ISODate;
}

/**
 * 是否属于「计划日期已到的待办」。
 *
 * 只处理仍在使用的普通任务：已归档、已进回收站、非待办、没有计划日期或
 * 计划日期在未来的都不变。日期按本地日历字符串比较，等于今天即视为到达。
 */
export function isDueTodoTask(
  task: Pick<Task, 'status' | 'planDate' | 'archivedAt' | 'deletedAt'>,
  today: ISODate,
): boolean {
  return (
    task.status === 'todo' &&
    task.archivedAt === null &&
    task.deletedAt === null &&
    task.planDate !== null &&
    isValidISODate(today) &&
    isValidISODate(task.planDate) &&
    task.planDate <= today
  );
}

/**
 * V2.5：把计划日期已到的待办每日任务自动转为进行中。
 *
 * - 在同一个 rw 事务中重新查询候选并逐条复用 updateTask，任一写入失败整批回滚；
 * - 只改变 status 与 updatedAt（由仓储严格递增维护），completedAt 对进行中为 null，
 *   计划日期、截止日期、描述、关联项目等其它字段原样保留；
 * - 无候选时不写入；重复调用幂等（已经转成进行中后不再是候选）。
 *
 * 返回实际被本次调用转换后的任务，按查询顺序排列。
 */
export async function autoStartDueTodoTasks(
  options: AutoStartDueTodoTasksOptions = {},
): Promise<Task[]> {
  const { database, now } = resolveDeps(options);
  const today = options.today ?? toISODate(new Date());
  if (!isValidISODate(today)) {
    throw new RangeError(`today 不是合法的本地日期：${today}`);
  }
  return database.transaction('rw', database.tasks, async () => {
    const todos = await listTaskRecords(
      { status: 'todo', archived: 'active', deletion: 'active' },
      database,
    );
    const due = todos.filter((task) => isDueTodoTask(task, today));
    if (due.length === 0) return [];
    const updated: Task[] = [];
    for (const task of due) {
      updated.push(await updateTaskRecord(task.id, { status: 'doing', now }, database));
    }
    return updated;
  });
}
