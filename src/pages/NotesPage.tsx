import { useEffect, useMemo, useState, type DragEvent } from 'react';
import { useNavigate, useParams } from 'react-router-dom';

import {
  CalendarOutlined,
  DeleteOutlined,
  HolderOutlined,
  MoreOutlined,
  PlusOutlined,
  PushpinFilled,
  PushpinOutlined,
  SearchOutlined,
  TagsOutlined,
} from '@ant-design/icons';
import { App, Button, Dropdown, Empty, Input, Spin, Tag, Tooltip } from 'antd';
import type { MenuProps } from 'antd';
import { useLiveQuery } from 'dexie-react-hooks';

import { PageContainer } from '@/components/PageContainer';
import { NoteCategoryManagerModal } from '@/pages/NoteCategoryManagerModal';
import { NoteEditor } from '@/pages/NoteEditor';
import {
  NOTE_CATEGORIES,
  isBuiltinNoteCategory,
  noteCategoryName,
  noteExcerpt,
  type Note,
  type NoteCategory,
  type NoteCategoryRecord,
} from '@/domain/notes';
import { listNoteCategories } from '@/services/noteCategories';
import {
  createNote,
  filterNotes,
  listNotes,
  reorderNormalNotes,
  softDeleteNote,
  toggleNotePin,
} from '@/services/notes';

type CategoryFilter = NoteCategory | 'all';

const NO_CUSTOM_CATEGORIES: NoteCategoryRecord[] = [];

const CATEGORY_TAG_CLASS: Record<string, string> = {
  work: 'note-tag--work',
  study: 'note-tag--study',
  life: 'note-tag--life',
  uncategorized: 'note-tag--other',
};

function noteTime(iso: string): string {
  return new Date(iso).toLocaleString('zh-CN', {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  });
}

/** 笔记列表：搜索、分类、置顶与普通笔记拖动排序。 */
export function NotesPage() {
  const { noteId } = useParams();
  return noteId ? <NoteEditor key={noteId} noteId={noteId} /> : <NotesList />;
}

function NotesList() {
  const { modal, message } = App.useApp();
  const navigate = useNavigate();
  const allNotes = useLiveQuery(() => listNotes(), []);
  const customCategories = useLiveQuery(() => listNoteCategories(), []) ?? NO_CUSTOM_CATEGORIES;
  const [query, setQuery] = useState('');
  const [category, setCategory] = useState<CategoryFilter>('all');
  const [categoryManagerOpen, setCategoryManagerOpen] = useState(false);
  const [draggingId, setDraggingId] = useState<string | null>(null);
  const [overId, setOverId] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);

  const notes = useMemo(
    () => filterNotes(allNotes ?? [], query, category),
    [allNotes, query, category],
  );
  const counts = useMemo(() => {
    const result = new Map<CategoryFilter, number>([['all', allNotes?.length ?? 0]]);
    for (const item of [...NOTE_CATEGORIES, ...customCategories.map((entry) => entry.id)]) {
      result.set(item, 0);
    }
    for (const note of allNotes ?? [])
      result.set(note.category, (result.get(note.category) ?? 0) + 1);
    return result;
  }, [allNotes, customCategories]);

  // 正在查看的自定义分类被删除后，筛选回到「全部」，不留下指向旧 ID 的空页面。
  useEffect(() => {
    if (category === 'all') return;
    const exists =
      isBuiltinNoteCategory(category) || customCategories.some((item) => item.id === category);
    if (!exists) setCategory('all');
  }, [category, customCategories]);

  async function handleCreate() {
    if (creating) return;
    setCreating(true);
    try {
      const note = await createNote({});
      navigate(`/notes/${note.id}`);
    } catch {
      message.error('新建笔记失败，请重试。');
      setCreating(false);
    }
  }

  function confirmDelete(note: Note) {
    modal.confirm({
      title: '删除笔记？',
      content: `「${note.title || '无标题笔记'}」将移入回收站，可在顶栏「回收站」中恢复。`,
      okText: '删除',
      okButtonProps: { danger: true },
      cancelText: '取消',
      centered: true,
      onOk: async () => {
        await softDeleteNote(note.id);
        message.success('已移入回收站');
      },
    });
  }

  async function handleDrop(event: DragEvent<HTMLElement>, target: Note) {
    event.preventDefault();
    event.stopPropagation();
    const sourceId = draggingId;
    setDraggingId(null);
    setOverId(null);
    if (!sourceId || sourceId === target.id || target.isPinned) return;
    const normal = (allNotes ?? []).filter((note) => !note.isPinned).map((note) => note.id);
    const sourceIndex = normal.indexOf(sourceId);
    const targetIndex = normal.indexOf(target.id);
    if (sourceIndex < 0 || targetIndex < 0) return;
    const next = [...normal];
    next.splice(sourceIndex, 1);
    next.splice(targetIndex, 0, sourceId);
    if (next.join('|') === normal.join('|')) return;
    try {
      await reorderNormalNotes(next);
      message.success('笔记顺序已保存');
    } catch {
      message.error('顺序保存失败，已恢复原排序。');
    }
  }

  const categoryFilters: CategoryFilter[] = [
    'all',
    ...NOTE_CATEGORIES,
    ...customCategories.map((item) => item.id),
  ];

  return (
    <PageContainer
      title="笔记"
      description="随手记录工作、学习与生活。用 # 标题、- 列表、- [ ] 待办整理内容。"
      extra={
        <Button
          type="primary"
          icon={<PlusOutlined />}
          loading={creating}
          onClick={() => void handleCreate()}
        >
          新建笔记
        </Button>
      }
    >
      <section className="notes-page" aria-label="笔记列表">
        <div className="notes-toolbar">
          <Input
            className="notes-search"
            size="large"
            allowClear
            prefix={<SearchOutlined aria-hidden="true" />}
            value={query}
            aria-label="搜索笔记"
            placeholder="搜索标题或正文…"
            onChange={(event) => setQuery(event.target.value)}
          />
          <div className="notes-categories" role="group" aria-label="按分类筛选笔记">
            {categoryFilters.map((item) => {
              const active = category === item;
              const label = item === 'all' ? '全部' : noteCategoryName(item, customCategories);
              return (
                <button
                  key={item}
                  type="button"
                  className={`notes-category${active ? ' is-active' : ''}`}
                  aria-pressed={active}
                  onClick={() => setCategory(item)}
                >
                  <span>{label}</span>
                  <span className="notes-category__count">{counts.get(item) ?? 0}</span>
                </button>
              );
            })}
          </div>
          <Tooltip title="新增、改名或删除自定义分类">
            <Button
              className="notes-category-manage"
              icon={<TagsOutlined />}
              onClick={() => setCategoryManagerOpen(true)}
            >
              管理分类
            </Button>
          </Tooltip>
        </div>

        {allNotes === undefined ? (
          <div className="notes-loading">
            <Spin />
          </div>
        ) : notes.length === 0 ? (
          <div className="notes-empty">
            <Empty
              image={Empty.PRESENTED_IMAGE_SIMPLE}
              description={
                allNotes.length === 0 ? (
                  <>
                    <strong>还没有笔记</strong>
                    <p>新建第一条记录，之后也能从这里修改、置顶或删除。</p>
                  </>
                ) : (
                  <>
                    <strong>没有匹配的笔记</strong>
                    <p>换个关键词或分类试试。</p>
                  </>
                )
              }
            >
              {allNotes.length === 0 ? (
                <Button type="primary" icon={<PlusOutlined />} onClick={() => void handleCreate()}>
                  新建第一条笔记
                </Button>
              ) : null}
            </Empty>
          </div>
        ) : (
          <div className="notes-grid">
            {notes.map((note) => {
              const menuItems: MenuProps['items'] = [
                {
                  key: 'pin',
                  icon: note.isPinned ? <PushpinFilled /> : <PushpinOutlined />,
                  label: note.isPinned ? '取消置顶' : '置顶',
                  onClick: () => void toggleNotePin(note.id),
                },
                { type: 'divider' },
                {
                  key: 'delete',
                  danger: true,
                  icon: <DeleteOutlined />,
                  label: '删除',
                  onClick: () => confirmDelete(note),
                },
              ];
              return (
                <article
                  key={note.id}
                  className={`note-card${note.isPinned ? ' is-pinned' : ''}${draggingId === note.id ? ' is-dragging' : ''}${overId === note.id ? ' is-drop-target' : ''}`}
                  role="link"
                  tabIndex={0}
                  aria-label={`打开笔记 ${note.title || '无标题笔记'}`}
                  draggable={!note.isPinned && query === '' && category === 'all'}
                  onClick={() => navigate(`/notes/${note.id}`)}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter') navigate(`/notes/${note.id}`);
                  }}
                  onDragStart={(event) => {
                    if (note.isPinned) return;
                    setDraggingId(note.id);
                    event.dataTransfer.effectAllowed = 'move';
                    event.dataTransfer.setData('text/plain', note.id);
                  }}
                  onDragOver={(event) => {
                    if (!draggingId || note.isPinned || draggingId === note.id) return;
                    event.preventDefault();
                    if (overId !== note.id) setOverId(note.id);
                  }}
                  onDrop={(event) => void handleDrop(event, note)}
                  onDragEnd={() => {
                    setDraggingId(null);
                    setOverId(null);
                  }}
                >
                  <div className="note-card__top">
                    <Tag
                      bordered={false}
                      className={`note-tag ${CATEGORY_TAG_CLASS[note.category] ?? 'note-tag--other'}`}
                    >
                      {noteCategoryName(note.category, customCategories)}
                    </Tag>
                    {note.isPinned ? (
                      <span className="note-card__pin">
                        <PushpinFilled aria-hidden="true" /> 置顶
                      </span>
                    ) : (
                      <span className="note-card__drag" title="拖动调整手工排序" aria-hidden="true">
                        <HolderOutlined />
                      </span>
                    )}
                    <span
                      className="note-card__actions"
                      onClick={(event) => event.stopPropagation()}
                    >
                      <Tooltip title={note.isPinned ? '取消置顶' : '置顶笔记'}>
                        <button
                          type="button"
                          className="note-icon-button"
                          aria-label={note.isPinned ? '取消置顶' : '置顶此笔记'}
                          aria-pressed={note.isPinned}
                          onClick={() => void toggleNotePin(note.id)}
                        >
                          {note.isPinned ? <PushpinFilled /> : <PushpinOutlined />}
                        </button>
                      </Tooltip>
                      <Dropdown trigger={['click']} menu={{ items: menuItems }}>
                        <button
                          type="button"
                          className="note-icon-button"
                          aria-label="笔记更多操作"
                          onClick={(event) => event.stopPropagation()}
                        >
                          <MoreOutlined />
                        </button>
                      </Dropdown>
                    </span>
                  </div>
                  <h2 className={`note-card__title${note.title.trim() ? '' : ' is-placeholder'}`}>
                    {note.title.trim() || '无标题笔记'}
                  </h2>
                  <p
                    className={`note-card__excerpt${note.content.trim() ? '' : ' is-placeholder'}`}
                  >
                    {noteExcerpt(note.content) || '写点什么吧…'}
                  </p>
                  <div className="note-card__foot">
                    <CalendarOutlined aria-hidden="true" />
                    <span>更新于 {noteTime(note.updatedAt)}</span>
                  </div>
                </article>
              );
            })}
          </div>
        )}
        {notes.length > 1 && query === '' && category === 'all' ? (
          <p className="notes-drag-hint">按住普通笔记卡片可拖动调整顺序；置顶笔记始终排在最前。</p>
        ) : null}
      </section>
      <NoteCategoryManagerModal
        open={categoryManagerOpen}
        onClose={() => setCategoryManagerOpen(false)}
      />
    </PageContainer>
  );
}
