// ============================================================
// 管理台的产业名录与默认产业（2026-12-04 审计 C-33）：只有这一份，管理台各页面都从这里取。
//  · 名录不在这里另抄：从 dataModel/scope 的 INDUSTRY_LABELS（产业代码 → 中文名，随 Industry 类型走）导出，
//    新增产业只改 scope 一处；顺序 = INDUSTRY_LABELS 里的书写顺序（手机 / 平板 / 穿戴 / 音频 / IoT / PC）。
//  · 默认产业「手机」：所有管理台界面锁定单产业、默认手机、不提供「全部产业」（Eason 11-03 定）。
//    取值保持不变，只是收拢成一个常量。
// ============================================================
import { INDUSTRY_LABELS } from '../../dataModel/scope';
import type { Industry } from '../../dataModel/types';

/** 管理台产业的中文名，固定顺序（与各表「产业」列的写法一致） */
export const ADMIN_INDUSTRIES: readonly string[] = Object.values(INDUSTRY_LABELS);

/** 产业代码 → 中文名（竞品对标按数据包里的产业代码取中文名） */
export const ADMIN_INDUSTRY_ENTRIES: readonly (readonly [code: Industry, label: string])[] =
  Object.entries(INDUSTRY_LABELS) as readonly [Industry, string][];

/** 管理台默认产业（中文名，与表里「产业」列同一种写法） */
export const DEFAULT_ADMIN_INDUSTRY = '手机';

/** 默认产业对应的产业代码（数据包 / 前台筛选用） */
export const DEFAULT_ADMIN_INDUSTRY_CODE: Industry = 'phone';
