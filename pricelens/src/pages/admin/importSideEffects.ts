// ============================================================
// 价格主表导入的「连带新增」预估（2026-12-04 审计 C-26，前端半）。
// 入库时服务端会按价格行自动往别的表写行（server/store.py 的 _plan_write 与 _add_*_rows）：
//  · 产品树：行里「新增型号 = 是」，或同批前面已声明新增该型号，而该 产业×品牌×型号×配置 不在产品树 → 补一行；
//  · 国家默认平台：行里的国家编码没登记过 → 补一行（默认平台取本批第一条该国家行的平台）；
//  · 时间匹配：行里的周没登记过 → 补一行；
//  · 补采任务：新插入的价格行命中「待补采」任务的定位键 → 自动置「已补录」。
// 这里按同一口径，在试运行阶段拿已解析的行和已装载的各表现状估出数量，入库前给用户看。
// 只是预估：最终以服务端返回的连带清单为准（试运行接口返回连带清单是服务端那一半，见修复日志）。
// 「新增平台 = 是」只是校验时的放行声明，平台不是一张表，不产生任何行——这里只数出来作提示。
// 系统里只有通用规则：不按具体型号 / 品牌 / 国家 / 平台分支。
// ============================================================
import { fetchAllRows, type TableRow } from '../../data/adminApi';

/** 补采任务的定位键列（与价格主表共用的列，去掉「版本」）：与 server/tables.py 的 RECRAWL_LOCATE_COLS 同一份口径 */
export const RECRAWL_LOCATE_COLS = ['国家编码', '产业', '品牌', '型号', '配置1', '配置2', '配置3', '配置4', '配置5', '平台', '周'] as const;

const s = (row: TableRow, col: string): string => (row[col] ?? '').trim();

/** 产品树的行键：产业 × 品牌 × 型号 × 配置1–5（去首尾空白；与 server/tables.py row_key_of('产品树') 同口径） */
export const treeKeyOf = (row: TableRow): string => ['产业', '品牌', '型号', '配置1', '配置2', '配置3', '配置4', '配置5'].map((c) => s(row, c)).join('\x1f');

/** 补采定位键（补采任务行与价格主表行同一函数） */
export const recrawlKeyOf = (row: TableRow): string => JSON.stringify(RECRAWL_LOCATE_COLS.map((c) => s(row, c)));

/** 用来比对「已有没有」的四张表现状 */
export interface SideEffectTables {
  tree: TableRow[];
  countries: TableRow[];
  time: TableRow[];
  /** 「待补采」状态的任务 */
  openTasks: TableRow[];
}

export interface ImportSideEffects {
  /** 将补进产品树的行（去重后的行键；个数 = 新增行数） */
  tree: string[];
  /** 将登记的国家：编码、国家名、会写进「默认平台」的平台 */
  countries: { code: string; name: string; platform: string }[];
  /** 将登记的周 */
  weeks: string[];
  /** 文件里声明「新增平台 = 是」的平台（去重；只是声明，不写任何表） */
  platforms: string[];
  /** 会被自动置「已补录」的待补采任务数 */
  tasks: number;
}

export const emptySideEffects = (): ImportSideEffects => ({ tree: [], countries: [], weeks: [], platforms: [], tasks: 0 });

/**
 * 估出这次导入会连带写入别的表的内容。
 * @param passingRows 会入库的行（校验状态为 更新 / 新增），保持文件里的先后——「默认平台取本批第一条该国家行」依赖顺序
 */
export function estimateImportSideEffects(passingRows: { row: TableRow; isNew: boolean }[], tables: SideEffectTables): ImportSideEffects {
  const out = emptySideEffects();
  const treeKeys = new Set(tables.tree.map(treeKeyOf));
  const declaredModels = new Set<string>();
  const knownCountries = new Set(tables.countries.map((r) => s(r, '国家编码')).filter(Boolean));
  const knownWeeks = new Set(tables.time.map((r) => s(r, '周')).filter(Boolean));
  const openTasks = new Map<string, number>();
  for (const t of tables.openTasks) {
    const k = recrawlKeyOf(t);
    openTasks.set(k, (openTasks.get(k) ?? 0) + 1);
  }
  const hitTasks = new Set<string>();
  for (const { row, isNew } of passingRows) {
    const model = ['产业', '品牌', '型号'].map((c) => s(row, c)).join('\x1f');
    // 与服务端同口径：带「系列」的行把该型号登记为「本批新增」，之后同型号、配置不在树里的行也一并补进产品树；
    // 已有型号的新配置声明「新增配置 = 是」时同样补入产品树。
    if (s(row, '系列')) declaredModels.add(model);
    if (s(row, '新增型号') === '是' || s(row, '新增配置') === '是' || declaredModels.has(model)) {
      const k = treeKeyOf(row);
      if (!treeKeys.has(k)) {
        treeKeys.add(k);
        out.tree.push(k);
      }
    }
    const cc = s(row, '国家编码');
    if (cc && !knownCountries.has(cc)) {
      knownCountries.add(cc);
      out.countries.push({ code: cc, name: s(row, '国家名'), platform: s(row, '平台') });
    }
    const wk = s(row, '周');
    if (wk && !knownWeeks.has(wk)) {
      knownWeeks.add(wk);
      out.weeks.push(wk);
    }
    if (s(row, '新增平台') === '是' && s(row, '平台') && !out.platforms.includes(s(row, '平台'))) out.platforms.push(s(row, '平台'));
    if (isNew) hitTasks.add(recrawlKeyOf(row));
  }
  for (const k of hitTasks) out.tasks += openTasks.get(k) ?? 0;
  return out;
}

/** 有任何连带写入（类型守卫：为 true 时 fx 不为 null） */
export function hasImportSideEffects(fx: ImportSideEffects | null): fx is ImportSideEffects {
  return !!fx && fx.tree.length + fx.countries.length + fx.weeks.length + fx.platforms.length + fx.tasks > 0;
}

/** 读出比对用的四张表（整表；产品树千行级、其余几十行）。任何一张读失败整体算失败——估不出来就不显示，不显示错的 */
export async function loadSideEffectTables(): Promise<SideEffectTables> {
  const [tree, countries, time, openTasks] = await Promise.all([
    fetchAllRows('产品树'),
    fetchAllRows('国家默认平台'),
    fetchAllRows('时间匹配'),
    fetchAllRows('补采任务', { filters: { 状态: '待补采' } }),
  ]);
  return { tree: tree.rows, countries: countries.rows, time: time.rows, openTasks: openTasks.rows };
}
