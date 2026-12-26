import { useEffect, useState, type FormEvent } from 'react';

import { DeleteOutlined, EditOutlined, LockOutlined, PlusOutlined } from '@ant-design/icons';
import { App, Button, Input, Modal, Tag } from 'antd';
import { useLiveQuery } from 'dexie-react-hooks';

import {
  NOTE_CATEGORIES,
  NOTE_CATEGORY_LABELS,
  NOTE_CATEGORY_NAME_MAX_LENGTH,
  validateNoteCategoryName,
  type NoteCategoryRecord,
} from '@/domain/notes';
import {
  createNoteCategory,
  deleteNoteCategory,
  listNoteCategories,
  renameNoteCategory,
} from '@/services/noteCategories';

const NO_CUSTOM_CATEGORIES: NoteCategoryRecord[] = [];

function errorText(error: unknown, fallback: string): string {
  return error instanceof Error ? error.message : fallback;
}

/** 管理自定义分类；内置分类只展示，数据写入与引用迁移都在服务层事务里完成。 */
export function NoteCategoryManagerModal({
  open,
  onClose,
}: {
  open: boolean;
  onClose: () => void;
}) {
  const { message, modal } = App.useApp();
  const categories = useLiveQuery(() => listNoteCategories(), []) ?? NO_CUSTOM_CATEGORIES;
  const [newName, setNewName] = useState('');
  const [addError, setAddError] = useState<string | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editingName, setEditingName] = useState('');
  const [rowError, setRowError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!open) return;
    setNewName('');
    setAddError(null);
    setEditingId(null);
    setEditingName('');
    setRowError(null);
    setBusy(false);
  }, [open]);

  useEffect(() => {
    if (editingId && !categories.some((item) => item.id === editingId)) {
      setEditingId(null);
      setRowError(null);
    }
  }, [categories, editingId]);

  async function handleAdd(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const error = validateNoteCategoryName(newName, categories);
    if (error) {
      setAddError(error);
      return;
    }
    setBusy(true);
    setAddError(null);
    try {
      const created = await createNoteCategory(newName);
      setNewName('');
      message.success(`已新增分类「${created.name}」`);
    } catch (cause) {
      setAddError(errorText(cause, '新增分类失败，请重试。'));
    } finally {
      setBusy(false);
    }
  }

  function startEdit(item: NoteCategoryRecord) {
    setEditingId(item.id);
    setEditingName(item.name);
    setAddError(null);
    setRowError(null);
  }

  async function handleRename(event: FormEvent<HTMLFormElement>, id: string) {
    event.preventDefault();
    if (busy) return;
    const error = validateNoteCategoryName(editingName, categories, id);
    if (error) {
      setRowError(error);
      return;
    }
    setBusy(true);
    setRowError(null);
    try {
      const renamed = await renameNoteCategory(id, editingName);
      setEditingId(null);
      setEditingName('');
      message.success(`已改名为「${renamed.name}」，原有笔记关联保持不变`);
    } catch (cause) {
      setRowError(errorText(cause, '修改分类失败，请重试。'));
    } finally {
      setBusy(false);
    }
  }

  function confirmDelete(item: NoteCategoryRecord) {
    if (busy) return;
    modal.confirm({
      title: `删除分类「${item.name}」？`,
      content: '该分类下的笔记不会被删除，将自动归入「未分类」，仍可正常查看和编辑。',
      okText: '删除分类',
      okButtonProps: { danger: true },
      cancelText: '取消',
      centered: true,
      onOk: async () => {
        setBusy(true);
        try {
          const { movedNotes } = await deleteNoteCategory(item.id);
          setEditingId((current) => (current === item.id ? null : current));
          message.success(
            movedNotes > 0 ? `已删除分类，${movedNotes} 篇笔记已归入未分类` : '已删除分类',
          );
        } catch (cause) {
          message.error(errorText(cause, '删除分类失败，请重试。'));
          throw cause;
        } finally {
          setBusy(false);
        }
      },
    });
  }

  return (
    <Modal
      open={open}
      title="管理分类"
      width={560}
      centered
      onCancel={onClose}
      footer={<Button onClick={onClose}>完成</Button>}
    >
      <p className="note-category-manager__hint">
        分类只保存在本机。重命名不会改变笔记的所属关系；删除自定义分类时，笔记会自动归入「未分类」。
      </p>
      <form className="note-category-manager__add" onSubmit={(event) => void handleAdd(event)}>
        <Input
          aria-label="新分类名称"
          placeholder="输入新的分类名称"
          value={newName}
          maxLength={NOTE_CATEGORY_NAME_MAX_LENGTH}
          showCount
          status={addError ? 'error' : undefined}
          disabled={busy}
          onChange={(event) => {
            setNewName(event.target.value);
            if (addError) setAddError(null);
          }}
        />
        <Button
          type="primary"
          htmlType="submit"
          icon={<PlusOutlined />}
          loading={busy && editingId === null}
        >
          新增分类
        </Button>
      </form>
      {addError ? (
        <p className="note-category-manager__error" role="alert">
          {addError}
        </p>
      ) : null}
      <div className="note-category-manager__list" role="list" aria-label="全部分类">
        {NOTE_CATEGORIES.map((id) => (
          <div key={id} className="note-category-manager__row is-builtin" role="listitem">
            <span className="note-category-manager__name">{NOTE_CATEGORY_LABELS[id]}</span>
            <Tag bordered={false}>内置</Tag>
            <span className="note-category-manager__protected">
              <LockOutlined aria-hidden="true" /> 受保护
            </span>
          </div>
        ))}
        {categories.length === 0 ? (
          <p className="note-category-manager__empty">还没有自定义分类，可在上方输入名称新增。</p>
        ) : null}
        {categories.map((item) => (
          <div key={item.id} className="note-category-manager__row" role="listitem">
            {editingId === item.id ? (
              <form
                className="note-category-manager__edit"
                onSubmit={(event) => void handleRename(event, item.id)}
              >
                <Input
                  autoFocus
                  aria-label={`修改分类名称 ${item.name}`}
                  value={editingName}
                  maxLength={NOTE_CATEGORY_NAME_MAX_LENGTH}
                  disabled={busy}
                  status={rowError ? 'error' : undefined}
                  onChange={(event) => {
                    setEditingName(event.target.value);
                    if (rowError) setRowError(null);
                  }}
                />
                <Button type="primary" htmlType="submit" loading={busy}>
                  保存
                </Button>
                <Button
                  onClick={() => {
                    setEditingId(null);
                    setRowError(null);
                  }}
                >
                  取消
                </Button>
                {rowError ? (
                  <p className="note-category-manager__error" role="alert">
                    {rowError}
                  </p>
                ) : null}
              </form>
            ) : (
              <>
                <span className="note-category-manager__name">{item.name}</span>
                <Tag bordered={false}>自定义</Tag>
                <span className="note-category-manager__actions">
                  <Button
                    type="text"
                    size="small"
                    icon={<EditOutlined />}
                    aria-label={`修改分类 ${item.name}`}
                    disabled={busy}
                    onClick={() => startEdit(item)}
                  >
                    改名
                  </Button>
                  <Button
                    type="text"
                    size="small"
                    danger
                    icon={<DeleteOutlined />}
                    aria-label={`删除分类 ${item.name}`}
                    disabled={busy}
                    onClick={() => confirmDelete(item)}
                  >
                    删除
                  </Button>
                </span>
              </>
            )}
          </div>
        ))}
      </div>
      <p className="note-category-manager__foot">自定义分类排在内置分类之后，按创建顺序显示。</p>
    </Modal>
  );
}
