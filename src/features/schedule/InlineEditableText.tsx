import { useEffect, useLayoutEffect, useRef, useState } from 'react';

import { Input } from 'antd';

export interface InlineEditableTextProps {
  value: string;
  /** 编辑态输入框的可访问名（阅读态不设 aria-label，靠文本内容） */
  ariaLabel: string;
  /** 阅读态容器类名 */
  className?: string;
  placeholder?: string;
  /** 允许 Alt+Enter 插入换行（详情）；标题保持单段语义 */
  allowNewline?: boolean;
  /** 超过两行时提供「展开详情 / 收起详情」 */
  allowExpand?: boolean;
  disabled?: boolean;
  onSave: (next: string) => void | Promise<void>;
}

/**
 * 行内可编辑文本：阅读态最多两行，点击进入编辑态。
 *
 * - Enter 保存并退出编辑；Esc 放弃本次编辑；
 * - `allowNewline` 时 Alt+Enter 在光标处插入换行（不退出编辑）；
 * - 中文输入法组合期间不触发保存/换行，避免误判；
 * - 展开/收起只影响 UI，不写回数据。
 */
export function InlineEditableText({
  value,
  ariaLabel,
  className,
  placeholder = '—',
  allowNewline = false,
  allowExpand = false,
  disabled = false,
  onSave,
}: InlineEditableTextProps) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(value);
  const [expanded, setExpanded] = useState(false);
  const [overflowing, setOverflowing] = useState(false);

  const displayRef = useRef<HTMLDivElement>(null);
  const closingRef = useRef(false);
  const caretRef = useRef<number | null>(null);

  // 阅读态：内容超出两行才显示展开入口；展开后保持入口以便收起
  useLayoutEffect(() => {
    const el = displayRef.current;
    if (!el || editing) return;
    const check = () => {
      if (expanded) return;
      const node = displayRef.current;
      if (!node) return;
      // 正常浏览器按真实高度判断；jsdom 等无布局环境（高度恒为 0）退化为文本特征判断
      const measured = node.scrollHeight > node.clientHeight + 1;
      const fallback = node.clientHeight === 0 && (value.includes('\n') || value.length > 60);
      setOverflowing(measured || fallback);
    };
    check();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(check);
    observer.observe(el);
    return () => observer.disconnect();
  }, [value, editing, expanded]);

  // 外部值变化（保存成功后的刷新）同步到草稿，但不要覆盖正在编辑的内容
  useEffect(() => {
    if (!editing) setDraft(value);
  }, [value, editing]);

  // Alt+Enter 插入换行后恢复光标位置，避免跳到末尾
  useLayoutEffect(() => {
    if (!editing || caretRef.current === null) return;
    const position = caretRef.current;
    caretRef.current = null;
    const el = document.activeElement as HTMLTextAreaElement | null;
    if (el && typeof el.setSelectionRange === 'function') el.setSelectionRange(position, position);
  }, [draft, editing]);

  function startEditing() {
    if (disabled || editing) return;
    setDraft(value);
    setEditing(true);
  }

  function finish(next: string) {
    closingRef.current = true;
    setEditing(false);
    if (next !== value) void onSave(next);
  }

  function handleKeyDown(event: React.KeyboardEvent<HTMLTextAreaElement>) {
    const native = event.nativeEvent;
    // 中文输入法组合期间（含候选框确认）不处理 Enter，避免误保存
    if (native.isComposing || event.keyCode === 229) return;

    if (event.key === 'Escape') {
      event.preventDefault();
      closingRef.current = true;
      setEditing(false);
      setDraft(value);
      return;
    }

    if (event.key !== 'Enter') return;

    if (allowNewline && event.altKey) {
      event.preventDefault();
      const el = event.currentTarget;
      const start = el.selectionStart ?? draft.length;
      const end = el.selectionEnd ?? start;
      const next = `${draft.slice(0, start)}\n${draft.slice(end)}`;
      caretRef.current = start + 1;
      setDraft(next);
      return;
    }

    // Enter（以及标题上的 Alt+Enter）一律保存，不插入换行
    event.preventDefault();
    finish(draft);
  }

  function handleBlur() {
    if (closingRef.current) {
      closingRef.current = false;
      return;
    }
    finish(draft);
  }

  if (editing) {
    return (
      <Input.TextArea
        variant="borderless"
        className={`task-inline task-inline--editing${className ? ` ${className}` : ''}`}
        aria-label={ariaLabel}
        value={draft}
        autoFocus
        autoSize={{ minRows: 1, maxRows: allowNewline ? 10 : 4 }}
        onChange={(event) => setDraft(event.target.value)}
        onBlur={handleBlur}
        onKeyDown={handleKeyDown}
      />
    );
  }

  const empty = value.length === 0;
  return (
    <div className="task-inline-wrap">
      <div
        ref={displayRef}
        className={`task-inline${empty ? ' task-inline--empty' : ''}${
          expanded ? ' task-inline--expanded' : ''
        }${className ? ` ${className}` : ''}`}
        role="textbox"
        tabIndex={disabled ? -1 : 0}
        aria-readonly="true"
        aria-label={ariaLabel}
        onClick={startEditing}
        onKeyDown={(event) => {
          if (event.key === 'Enter' || event.key === ' ') {
            event.preventDefault();
            startEditing();
          }
        }}
      >
        {empty ? placeholder : value}
      </div>
      {allowExpand && (overflowing || expanded) && !empty ? (
        <button
          type="button"
          className="task-inline__toggle"
          onClick={(event) => {
            event.stopPropagation();
            setExpanded((current) => !current);
          }}
        >
          {expanded ? '收起详情' : '展开详情'}
        </button>
      ) : null}
    </div>
  );
}
