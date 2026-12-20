import { useEffect, useState } from 'react';
import { pendingActionText } from '../../components/dirtyCopy';
import { registerReloadDirtyCheck } from '../../data/serviceMode';
import { registerLeaveGuard } from '../../state/leaveGuard';
import type { OpsPostReviewItem } from './opsApi';

type Draft = {
  url?: string;
  note?: string;
  original: Pick<OpsPostReviewItem, 'preLinkId' | 'preLinkUrl' | 'preSalesStatus'>;
};

/** 同一条采后任务的表格和详情共用草稿。只存在当前工作台，不跨账号或浏览器会话。 */
function keyOf(item: OpsPostReviewItem): string {
  return JSON.stringify([item.rowId, item.cc, item.week, item.industry, item.platform, item.brand,
    item.model, item.c1, item.c2, item.c3, item.c4, item.c5, item.option, item.linkNo, item.issueType]);
}

/** 行内编辑失焦会自动保存。在登录过期或页面重载前单独保护，避免双重离开确认。 */
export function useOpsDraftGuard(dirty: boolean) {
  useEffect(() => {
    if (!dirty) return;
    const unwatch = registerReloadDirtyCheck(() => true);
    const warn = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = '';
    };
    window.addEventListener('beforeunload', warn);
    return () => {
      unwatch();
      window.removeEventListener('beforeunload', warn);
    };
  }, [dirty]);
}

export function usePostDrafts() {
  const [drafts, setDrafts] = useState<Record<string, Draft>>({});
  const count = Object.keys(drafts).length;
  useOpsDraftGuard(count > 0);
  useEffect(() => {
    if (!count) return;
    return registerLeaveGuard(() => window.confirm(pendingActionText(count, '离开', '条采后修改')));
  }, [count]);

  const edit = (item: OpsPostReviewItem, field: 'url' | 'note', value: string | undefined, initial?: string) => {
    const key = keyOf(item);
    setDrafts((prev) => {
      const next = { ...prev };
      const draft: Draft = { ...prev[key], original: prev[key]?.original ?? {
        preLinkId: item.preLinkId, preLinkUrl: item.preLinkUrl, preSalesStatus: item.preSalesStatus,
      } };
      if (value == null || value === (initial ?? (field === 'note' ? item.note : item.newUrl))) delete draft[field];
      else draft[field] = value;
      if (draft.url != null || draft.note != null) next[key] = draft;
      else delete next[key];
      return next;
    });
  };
  const clear = (item: OpsPostReviewItem) => {
    const key = keyOf(item);
    setDrafts((prev) => {
      if (!(key in prev)) return prev;
      const next = { ...prev };
      delete next[key];
      return next;
    });
  };
  return { get: (item: OpsPostReviewItem): Draft | undefined => drafts[keyOf(item)], edit, clear };
}

export type PostDrafts = ReturnType<typeof usePostDrafts>;
