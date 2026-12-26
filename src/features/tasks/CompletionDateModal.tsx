import { DatePicker, Modal } from 'antd';
import dayjs from 'dayjs';
import { useEffect, useState } from 'react';

import { todayISO } from '@/lib/clock';
import type { ISODate } from '@/lib/period';

export interface CompletionDateModalProps {
  open: boolean;
  /** 空值表示尚未选择，打开时默认回到今天。 */
  initialDate?: ISODate | null;
  confirmLoading?: boolean;
  onCancel: () => void;
  onConfirm: (date: ISODate) => void;
}

/**
 * 完成日期选择弹窗。
 *
 * 只负责收集日期，不写库：每日日程、状态分类页暂存、编辑表单和今日/全部任务页
 * 共用此组件并各自决定保存时机。默认今天；可以选择过去的日期，不允许未来日期。
 */
export function CompletionDateModal({
  open,
  initialDate = null,
  confirmLoading = false,
  onCancel,
  onConfirm,
}: CompletionDateModalProps) {
  const [date, setDate] = useState<ISODate>(() => initialDate ?? todayISO());

  useEffect(() => {
    if (open) {
      setDate(initialDate ?? todayISO());
    }
  }, [open, initialDate]);

  const disabledDate = (current: dayjs.Dayjs): boolean => current.isAfter(dayjs(), 'day');

  return (
    <Modal
      open={open}
      title="确认任务完成"
      width={420}
      centered
      okText="确认"
      cancelText="取消"
      confirmLoading={confirmLoading}
      maskClosable={!confirmLoading}
      closable={!confirmLoading}
      keyboard={!confirmLoading}
      onOk={() => onConfirm(date)}
      onCancel={onCancel}
      destroyOnHidden
    >
      <div className="completion-date-modal">
        <p>请选择该任务实际完成的日期。</p>
        <label htmlFor="completion-date-input">完成日期</label>
        <DatePicker
          id="completion-date-input"
          aria-label="完成日期"
          value={dayjs(date)}
          format="YYYY-MM-DD"
          allowClear={false}
          disabledDate={disabledDate}
          style={{ width: '100%' }}
          onChange={(value) => {
            if (value) {
              setDate(value.format('YYYY-MM-DD'));
            }
          }}
        />
        <p className="completion-date-modal__hint">可选过去日期，不能选择未来日期。</p>
      </div>
    </Modal>
  );
}
