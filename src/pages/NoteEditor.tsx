import {
  Fragment,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
  type KeyboardEvent,
} from 'react';
import { useNavigate } from 'react-router-dom';

import {
  ArrowLeftOutlined,
  CheckOutlined,
  DeleteOutlined,
  PushpinFilled,
  PushpinOutlined,
} from '@ant-design/icons';
import { App, Button, Empty, Input, Select, Spin, Tooltip } from 'antd';
import type { TextAreaRef } from 'antd/es/input/TextArea';
import { useLiveQuery } from 'dexie-react-hooks';

import { PageContainer } from '@/components/PageContainer';
import {
  applyNoteFormat,
  getActiveNoteFormats,
  parseNoteLine,
  splitBoldSegments,
  toggleNoteChecklistAtLine,
  type NoteFormat,
  type TextSelection,
} from '@/editor/noteFormatting';
import {
  NOTE_CATEGORIES,
  isNoteCategory,
  noteCategoryName,
  type NoteCategory,
} from '@/domain/notes';
import { listNoteCategories } from '@/services/noteCategories';
import { getNote, softDeleteNote, toggleNotePin, updateNote } from '@/services/notes';

interface EditorSnapshot {
  content: string;
  selection: TextSelection;
}

interface EditorHistory {
  past: EditorSnapshot[];
  future: EditorSnapshot[];
}

interface FormatButtonSpec {
  format: NoteFormat;
  label: string;
  name: string;
  hint: string;
}

const TOOLBAR_GROUPS: readonly { label: string; items: readonly FormatButtonSpec[] }[] = [
  {
    label: '标题级别',
    items: [
      { format: 'h1', label: 'H1', name: '一级标题', hint: '一级标题（H1）· 再次点击取消' },
      { format: 'h2', label: 'H2', name: '二级标题', hint: '二级标题（H2）· 再次点击取消' },
      { format: 'h3', label: 'H3', name: '三级标题', hint: '三级标题（H3）· 再次点击取消' },
    ],
  },
  {
    label: '列表与任务',
    items: [
      {
        format: 'bullet',
        label: '列表',
        name: '无序列表',
        hint: '无序列表 · 再次点击取消，也可与待办互转',
      },
      {
        format: 'todo',
        label: '待办',
        name: '待办事项',
        hint: '待办事项 · 再次点击取消，可与已完成互转',
      },
      {
        format: 'done',
        label: '已完成',
        name: '已完成事项',
        hint: '已完成事项 · 再次点击取消，可与待办互转',
      },
    ],
  },
  {
    label: '行内格式',
    items: [
      {
        format: 'bold',
        label: 'B',
        name: '加粗',
        hint: '加粗 · 选中文字后点击；无选区时插入空标记',
      },
    ],
  },
];

const UNDO_LIMIT = 120;

function noteTime(iso: string): string {
  return new Date(iso).toLocaleString('zh-CN', {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function FormatButton({
  spec,
  active,
  onFormat,
  onRememberSelection,
}: {
  spec: FormatButtonSpec;
  active: boolean;
  onFormat: (format: NoteFormat) => void;
  onRememberSelection: () => void;
}) {
  return (
    <Tooltip title={spec.hint}>
      <button
        type="button"
        className={`note-format-button${active ? ' is-active' : ''}${
          spec.format === 'bold' ? ' note-format-button--bold' : ''
        }`}
        data-format={spec.format}
        aria-label={spec.name}
        aria-pressed={active}
        // 记录按下按钮前用户确认的选区。自动保存或自适应高度可能触发重渲染，
        // 此时浏览器/输入组件会暂时把 DOM 光标放到末尾；工具栏应继续作用于原选区。
        onPointerDown={(event) => {
          if (event.button === 0) onRememberSelection();
        }}
        // 鼠标点击不抢走 TextArea 的焦点，选区才不会在格式化之前消失。
        onMouseDown={(event) => {
          if (event.button === 0) event.preventDefault();
        }}
        onClick={() => onFormat(spec.format)}
      >
        {spec.label}
      </button>
    </Tooltip>
  );
}

function NoteFormatToolbar({
  activeFormats,
  onFormat,
  onRememberSelection,
}: {
  activeFormats: ReadonlySet<NoteFormat>;
  onFormat: (format: NoteFormat) => void;
  onRememberSelection: () => void;
}) {
  return (
    <div className="note-format-toolbar" role="toolbar" aria-label="笔记排版工具栏">
      {TOOLBAR_GROUPS.map((group) => (
        <Fragment key={group.label}>
          <div className="note-format-toolbar__group" role="group" aria-label={group.label}>
            {group.items.map((spec) => (
              <FormatButton
                key={spec.format}
                spec={spec}
                active={activeFormats.has(spec.format)}
                onFormat={onFormat}
                onRememberSelection={onRememberSelection}
              />
            ))}
          </div>
        </Fragment>
      ))}
    </div>
  );
}

/** 笔记详情：轻量 Markdown 编辑器、排版工具栏、预览、自动保存与撤销历史。 */
export function NoteEditor({ noteId }: { noteId: string }) {
  const navigate = useNavigate();
  const { modal, message } = App.useApp();
  const note = useLiveQuery(() => getNote(noteId), [noteId]);
  const customCategories = useLiveQuery(() => listNoteCategories(), []) ?? [];
  const [title, setTitle] = useState('');
  const [content, setContent] = useState('');
  const [category, setCategory] = useState<NoteCategory>('uncategorized');
  const [hydrated, setHydrated] = useState(false);
  const [saveState, setSaveState] = useState<'saved' | 'saving' | 'error'>('saved');
  const [preview, setPreview] = useState(false);
  const [selection, setSelection] = useState<TextSelection>({ start: 0, end: 0 });
  const hydratedId = useRef<string | null>(null);
  const latestDraft = useRef({ title: '', content: '', category: 'uncategorized' as NoteCategory });
  const savedDraft = useRef({ title: '', content: '', category: 'uncategorized' as NoteCategory });
  const removed = useRef(false);
  latestDraft.current = { title, content, category };

  const editorRef = useRef<TextAreaRef | null>(null);
  const contentValueRef = useRef('');
  const selectionRef = useRef<TextSelection>(selection);
  const pendingSelectionRef = useRef<TextSelection | null>(null);
  const toolbarSelectionRef = useRef<TextSelection | null>(null);
  const historyRef = useRef<EditorHistory>({ past: [], future: [] });
  const composingRef = useRef(false);
  const compositionSnapshotRef = useRef<EditorSnapshot | null>(null);
  contentValueRef.current = content;

  // 只在切换到另一条笔记时初始化，避免覆盖正在输入的内容。
  useEffect(() => {
    if (!note || hydratedId.current === note.id) return;
    setTitle(note.title);
    setContent(note.content);
    setCategory(note.category);
    savedDraft.current = { title: note.title, content: note.content, category: note.category };
    hydratedId.current = note.id;
    contentValueRef.current = note.content;
    const initialSelection = { start: 0, end: 0 };
    selectionRef.current = initialSelection;
    setSelection(initialSelection);
    pendingSelectionRef.current = null;
    historyRef.current = { past: [], future: [] };
    composingRef.current = false;
    compositionSnapshotRef.current = null;
    setHydrated(true);
    setSaveState('saved');
  }, [note]);

  // 工具栏/撤销修改文本后，等 React 把新值写进 TextArea，再恢复计算出的选区与焦点。
  useLayoutEffect(() => {
    if (preview) return;
    const pending = pendingSelectionRef.current;
    if (!pending) return;
    pendingSelectionRef.current = null;
    const element = editorRef.current?.resizableTextArea?.textArea;
    if (!element) return;
    element.focus({ preventScroll: true });
    const start = Math.min(Math.max(pending.start, 0), element.value.length);
    const end = Math.min(Math.max(pending.end, start), element.value.length);
    element.setSelectionRange(start, end);
    const actual = { start, end };
    selectionRef.current = actual;
    setSelection((previous) =>
      previous.start === actual.start && previous.end === actual.end ? previous : actual,
    );
  }, [content, preview]);

  // 离开编辑器时把尚在防抖等待的输入立即写入，返回列表或关闭页面都不丢失。
  useEffect(
    () => () => {
      if (removed.current) return;
      const draft = latestDraft.current;
      const saved = savedDraft.current;
      if (
        draft.title !== saved.title ||
        draft.content !== saved.content ||
        draft.category !== saved.category
      ) {
        void updateNote(noteId, draft).catch(() => {});
      }
    },
    [noteId],
  );

  useEffect(() => {
    if (!hydrated || !note || note.deletedAt) return;
    const draft = latestDraft.current;
    if (
      draft.title === note.title &&
      draft.content === note.content &&
      draft.category === note.category
    ) {
      return;
    }
    setSaveState('saving');
    const timer = window.setTimeout(async () => {
      try {
        const snapshot = latestDraft.current;
        await updateNote(noteId, snapshot);
        savedDraft.current = snapshot;
        setSaveState('saved');
      } catch {
        setSaveState('error');
      }
    }, 550);
    return () => window.clearTimeout(timer);
  }, [title, content, category, hydrated, noteId, note]);

  const activeFormats = useMemo(
    () => getActiveNoteFormats(content, selection),
    [content, selection],
  );

  if (note === undefined) {
    return (
      <PageContainer title="笔记">
        <div className="notes-loading">
          <Spin />
        </div>
      </PageContainer>
    );
  }
  if (note === null || note.deletedAt) {
    return (
      <PageContainer title="笔记">
        <div className="notes-missing">
          <Empty description="这条笔记不存在或已被删除。">
            <Button type="primary" onClick={() => navigate('/notes')}>
              返回笔记列表
            </Button>
          </Empty>
        </div>
      </PageContainer>
    );
  }

  function confirmDelete() {
    modal.confirm({
      title: '删除笔记？',
      content: '笔记将移入回收站，可在顶栏「回收站」中恢复。',
      okText: '删除',
      okButtonProps: { danger: true },
      cancelText: '取消',
      centered: true,
      onOk: async () => {
        removed.current = true;
        await softDeleteNote(noteId);
        message.success('已移入回收站');
        navigate('/notes');
      },
    });
  }

  const words = content.trim() ? content.trim().split(/\s+/u).length : 0;

  function getTextarea(): HTMLTextAreaElement | null {
    return editorRef.current?.resizableTextArea?.textArea ?? null;
  }

  function readSelection(element: HTMLTextAreaElement | null): TextSelection {
    return element
      ? { start: element.selectionStart, end: element.selectionEnd }
      : selectionRef.current;
  }

  function storeSelection(next: TextSelection): void {
    const previous = selectionRef.current;
    if (previous.start === next.start && previous.end === next.end) return;
    selectionRef.current = next;
    setSelection(next);
  }

  function syncSelection(element?: HTMLTextAreaElement | null): void {
    const target = element ?? getTextarea();
    if (target) storeSelection(readSelection(target));
  }

  function pushPast(snapshot: EditorSnapshot): void {
    const history = historyRef.current;
    history.past.push(snapshot);
    if (history.past.length > UNDO_LIMIT) history.past.shift();
    history.future = [];
  }

  function restoreSnapshot(snapshot: EditorSnapshot): void {
    contentValueRef.current = snapshot.content;
    selectionRef.current = snapshot.selection;
    pendingSelectionRef.current = snapshot.selection;
    setSelection(snapshot.selection);
    setContent(snapshot.content);
  }

  function handleContentChange(event: ChangeEvent<HTMLTextAreaElement>): void {
    const next = event.target.value;
    const previous = contentValueRef.current;
    if (next !== previous) {
      if (!composingRef.current) {
        pushPast({ content: previous, selection: selectionRef.current });
      }
      contentValueRef.current = next;
      setContent(next);
    }
    storeSelection(readSelection(event.target));
  }

  function handleUndo(): void {
    const history = historyRef.current;
    const previous = history.past.pop();
    if (!previous) return;
    const live = preview ? selectionRef.current : readSelection(getTextarea());
    history.future.push({ content: contentValueRef.current, selection: live });
    restoreSnapshot(previous);
  }

  function handleRedo(): void {
    const history = historyRef.current;
    const next = history.future.pop();
    if (!next) return;
    const live = preview ? selectionRef.current : readSelection(getTextarea());
    history.past.push({ content: contentValueRef.current, selection: live });
    restoreSnapshot(next);
  }

  function handleEditorKeyDown(event: KeyboardEvent<HTMLTextAreaElement>): void {
    // 输入法组合期间的 Ctrl+Z / Ctrl+Y 交还给输入法，不打断拼音或候选词。
    if (!(event.ctrlKey || event.metaKey) || event.altKey) return;
    if (composingRef.current || event.nativeEvent.isComposing) return;
    const key = event.key.toLowerCase();
    if (key === 'z') {
      event.preventDefault();
      if (event.shiftKey) handleRedo();
      else handleUndo();
    } else if (key === 'y') {
      event.preventDefault();
      handleRedo();
    }
  }

  function applyFormat(format: NoteFormat): void {
    const remembered = toolbarSelectionRef.current;
    toolbarSelectionRef.current = null;
    // 候选词确认中不往 TextArea 里塞文本；等输入法结束后再点即可。
    if (composingRef.current) return;
    const element = getTextarea();
    const before = contentValueRef.current;
    // 优先使用按下格式按钮前记录的选区；程序化重渲染会让 DOM 的 sel 暂时
    // 落到文本末尾，不能把用户刚刚选中的文字当成折叠光标。
    const liveSelection = remembered ?? readSelection(element);
    const result = applyNoteFormat(before, liveSelection, format);
    if (result.content === before) {
      storeSelection(result.selection);
      if (element) {
        element.focus({ preventScroll: true });
        element.setSelectionRange(result.selection.start, result.selection.end);
        storeSelection(readSelection(element));
      }
      return;
    }
    pushPast({ content: before, selection: liveSelection });
    contentValueRef.current = result.content;
    selectionRef.current = result.selection;
    pendingSelectionRef.current = result.selection;
    setSelection(result.selection);
    setContent(result.content);
  }

  function togglePreview(): void {
    if (!preview) {
      const element = getTextarea();
      if (element) {
        const live = readSelection(element);
        storeSelection(live);
        pendingSelectionRef.current = live;
      }
    }
    setPreview((value) => !value);
  }

  function toggleChecklist(index: number): void {
    const current = contentValueRef.current;
    const next = toggleNoteChecklistAtLine(current, index);
    if (next === null || next === current) return;
    pushPast({ content: current, selection: selectionRef.current });
    contentValueRef.current = next;
    setContent(next);
  }

  return (
    <PageContainer
      title="笔记详情"
      description="编辑会自动保存到本机，离开页面不会丢失已经保存的内容。"
      extra={
        <Button icon={<ArrowLeftOutlined />} onClick={() => navigate('/notes')}>
          返回笔记列表
        </Button>
      }
    >
      <section className="note-editor" aria-label="笔记编辑器">
        <div className="note-editor__bar">
          <Select
            aria-label="笔记分类"
            value={category}
            className="note-editor__category"
            options={[
              ...NOTE_CATEGORIES.map((item) => ({
                value: item,
                label: noteCategoryName(item, customCategories),
              })),
              ...customCategories.map((item) => ({ value: item.id, label: item.name })),
            ]}
            onChange={(value: string) => {
              if (isNoteCategory(value)) setCategory(value);
            }}
          />
          <span className="note-editor__spacer" />
          <span className={`note-save-state is-${saveState}`} role="status" aria-live="polite">
            {saveState === 'saved' ? (
              <>
                <CheckOutlined aria-hidden="true" /> 已保存
              </>
            ) : saveState === 'saving' ? (
              '正在保存…'
            ) : (
              '保存失败，请继续输入或重试'
            )}
          </span>
          <Tooltip title={note.isPinned ? '取消置顶' : '置顶此笔记'}>
            <Button
              type={note.isPinned ? 'primary' : 'default'}
              ghost={note.isPinned}
              icon={note.isPinned ? <PushpinFilled /> : <PushpinOutlined />}
              aria-label={note.isPinned ? '取消置顶' : '置顶此笔记'}
              onClick={() => void toggleNotePin(noteId)}
            >
              {note.isPinned ? '已置顶' : '置顶'}
            </Button>
          </Tooltip>
          <Button icon={<DeleteOutlined />} danger onClick={confirmDelete}>
            删除
          </Button>
        </div>
        <Input
          className="note-editor__title"
          variant="borderless"
          value={title}
          maxLength={120}
          placeholder="无标题笔记"
          aria-label="笔记标题"
          onChange={(event) => setTitle(event.target.value)}
        />
        <div className="note-editor__meta">
          <span>创建于 {noteTime(note.createdAt)}</span>
          <span>·</span>
          <span>最近保存 {noteTime(note.updatedAt)}</span>
          <span>·</span>
          <span>{content.length} 字符</span>
          <span>·</span>
          <span>{words} 词</span>
          <span className="note-editor__spacer" />
          <Button size="small" onClick={togglePreview}>
            {preview ? '返回编辑' : '预览排版'}
          </Button>
        </div>
        {preview ? (
          <div className="note-preview" aria-label="笔记预览">
            <NoteMarkdown content={content} onToggleChecklist={toggleChecklist} />
          </div>
        ) : (
          <>
            <NoteFormatToolbar
              activeFormats={activeFormats}
              onFormat={applyFormat}
              onRememberSelection={() => {
                // pointerdown 发生在鼠标默认动作（聚焦按钮）之前，此时读到的
                // DOM 选区就是用户刚刚选好的范围。不能只依赖 React onSelect：
                // 自动化或部分输入法/辅助技术设置选区时，浏览器未必派发 select。
                const element = getTextarea();
                toolbarSelectionRef.current = element
                  ? readSelection(element)
                  : selectionRef.current;
              }}
            />
            <Input.TextArea
              ref={editorRef}
              className="note-editor__content"
              variant="borderless"
              value={content}
              aria-label="笔记正文"
              placeholder={'从这里开始记录…\n\n# 标题\n- 列表项\n- [ ] 待办事项\n- [x] 已完成事项'}
              // 固定编辑区高度，只让正文自己滚动。不要恢复 autoSize：
              // 长文把 TextArea 撑高会进而撑高整页，把标题和排版工具栏滚出视口。
              rows={16}
              onChange={handleContentChange}
              onSelect={(event) => syncSelection(event.currentTarget)}
              onKeyUp={(event) => syncSelection(event.currentTarget)}
              onClick={(event) => syncSelection(event.currentTarget)}
              onKeyDown={handleEditorKeyDown}
              onCompositionStart={(event) => {
                composingRef.current = true;
                compositionSnapshotRef.current = {
                  content: contentValueRef.current,
                  selection: readSelection(event.currentTarget),
                };
              }}
              onCompositionEnd={(event) => {
                composingRef.current = false;
                const snapshot = compositionSnapshotRef.current;
                compositionSnapshotRef.current = null;
                const next = event.currentTarget.value;
                const previous = contentValueRef.current;
                if (next !== previous) {
                  contentValueRef.current = next;
                  setContent(next);
                }
                if (snapshot && snapshot.content !== next) pushPast(snapshot);
                storeSelection(readSelection(event.currentTarget));
              }}
            />
          </>
        )}
        <p className="note-editor__hint">
          可用上方工具栏，或直接输入 Markdown：<code># </code>、<code>## </code>、<code>### </code>{' '}
          是标题，<code>- </code> 是列表，<code>**文字**</code> 是加粗，
          <code>- [ ] </code> 是待办、<code>- [x] </code> 是已完成。<code>Ctrl+Z</code> 撤销，
          <code>Ctrl+Y</code> 重做。内容只保存在本机。
        </p>
      </section>
    </PageContainer>
  );
}

/** 行内加粗片段全部作为 React 文本节点渲染，不解析 HTML。 */
function InlineBold({ text }: { text: string }) {
  return (
    <>
      {splitBoldSegments(text).map((segment, index) =>
        segment.bold ? (
          <strong key={index}>{segment.text}</strong>
        ) : (
          <Fragment key={index}>{segment.text}</Fragment>
        ),
      )}
    </>
  );
}

function checklistLabel(text: string): string {
  return splitBoldSegments(text)
    .map((segment) => segment.text)
    .join('');
}

/** 无第三方 markdown 依赖的只读排版预览，所有内容按 React 文本渲染。 */
export function NoteMarkdown({
  content,
  onToggleChecklist,
}: {
  content: string;
  onToggleChecklist: (lineIndex: number) => void;
}) {
  if (!content.trim())
    return <p className="note-preview__empty">还没有内容，切换到编辑开始写吧。</p>;
  return (
    <div className="note-markdown">
      {content.split(/\r?\n/).map((line, index) => {
        const parsed = parseNoteLine(line);
        if (parsed.kind === 'heading' && parsed.headingLevel <= 3) {
          const body = <InlineBold text={parsed.body} />;
          return parsed.headingLevel === 1 ? (
            <h2 key={index}>{body}</h2>
          ) : parsed.headingLevel === 2 ? (
            <h3 key={index}>{body}</h3>
          ) : (
            <h4 key={index}>{body}</h4>
          );
        }
        if (parsed.kind === 'todo' || parsed.kind === 'done') {
          const checked = parsed.kind === 'done';
          return (
            <p key={index} className={`note-check${checked ? ' is-done' : ''}`}>
              <button
                type="button"
                className="note-check__box"
                role="checkbox"
                aria-checked={checked}
                aria-label={`${checked ? '取消完成' : '标记完成'}：${checklistLabel(parsed.body)}`}
                onClick={() => onToggleChecklist(index)}
              >
                {checked ? '✓' : ''}
              </button>
              <InlineBold text={parsed.body} />
            </p>
          );
        }
        if (parsed.kind === 'bullet') {
          return (
            <p key={index} className="note-bullet">
              <span aria-hidden="true">•</span> <InlineBold text={parsed.body} />
            </p>
          );
        }
        if (!line.trim()) return <br key={index} />;
        return (
          <p key={index}>
            <InlineBold text={line} />
          </p>
        );
      })}
    </div>
  );
}
