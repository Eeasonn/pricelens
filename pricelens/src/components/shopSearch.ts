// 平台搜索。取价平台浮层（ChannelSelectPopover）与多平台对比的「添加平台」共用。
// 2026-12-04 审计修复 D-11 / D-12：2026-12-01 数据重构后一个国家每个平台只有一条渠道、
// 事实行没有店铺 / 卖家——原「渠道 / 卖家跨平台搜索（先到先得截断到 50 条）」没有了搜索
// 对象，截断口径（D-11：渠道命中挤占卖家命中）也就不存在了。现在只按平台名匹配；
// 一国的平台只有个位数到二十几个，全量返回、不截断。
import { dimChannel } from '../data';

/** 当前国家有数据的平台（维表首次出现序） */
export function platformsOfCountry(cc: string): string[] {
  const out: string[] = [];
  for (const c of dimChannel) {
    if (c.country_code !== cc || out.includes(c.platform)) continue;
    out.push(c.platform);
  }
  return out;
}

/** 按平台名匹配（不区分大小写）；空搜索词 = 全部平台 */
export function searchPlatforms(cc: string, query: string): string[] {
  const q = query.trim().toLowerCase();
  return platformsOfCountry(cc).filter((p) => p.toLowerCase().includes(q));
}
