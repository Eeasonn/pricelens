// ============================================================
// 2026-11-29 审计修复 P2-19：英文句子里的 it / us / my / id 被当成国家码，页头 AI 搜索
// 直接切国家。国家码正则不区分大小写：`show it in USD` → IT、`give us the trend` → US、
// `my price trend` → MY、`price id 12` → ID。中文输入基本不触发。
// 契约：国家码只在全大写且两侧非字母时才算显式国家码（core.ts 的 knownEntityInText
// 与 countryOfText 两处同改）；「RU 价格」「usd」等既有用例不变。
// ============================================================
// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { defaultFilters } from '../../state/FiltersContext';
import { buildAgentContext, buildFilterPatch, classifyIntent, resolveAgentEntities, runAgent } from '../core';
import type { FiltersState } from '../../state/filtersTypes';

const state: FiltersState = { ...defaultFilters, countryCode: 'RU' };

describe('P2-19 · 英文句子里的普通词不再被当成国家码', () => {
  it('show it in USD / give us the trend / my price trend / price id 12：都不产出 countryCode', () => {
    for (const [text, wrong] of [['show it in USD', 'IT'], ['give us the trend', 'US'], ['my price trend', 'MY'], ['price id 12', 'ID']] as const) {
      const entities = resolveAgentEntities(text, state);
      expect(entities.explicitCountry, text).toBe(false);
      expect(entities.countryCode, text).toBe('RU'); // 回落当前国家，不是 IT / US / MY / ID
      expect(entities.countryCode, text).not.toBe(wrong);
      const patch = buildFilterPatch(text, state);
      expect(patch.countryCode, text).toBeUndefined();
    }
    // `show it in USD` 只改币种
    expect(buildFilterPatch('show it in USD', state)).toEqual({ currency: 'usd' });
  });

  it('页头快搜路径：四句话都不换国家（runAgent 的口径标签仍是俄罗斯）', async () => {
    for (const text of ['show it in USD', 'give us the trend', 'my price trend', 'price id 12']) {
      const response = await runAgent(text, buildAgentContext('dashboard', state, []));
      // 口径标签取国家维表名称（RU = 「R国」）；关键是仍是当前国家、没被切成 IT / US / MY / ID
      expect(response.scopeLabel?.startsWith('R国'), text).toBe(true);
    }
  });

  it('既有用例不变：全大写国家码（两侧非字母）仍是显式国家；「usd」不触发', () => {
    expect(resolveAgentEntities('RU 价格', state)).toMatchObject({ countryCode: 'RU', explicitCountry: true });
    expect(resolveAgentEntities('FR Mate X6 trend', state)).toMatchObject({ countryCode: 'FR', explicitCountry: true });
    expect(resolveAgentEntities('DE 和 GB 的价格趋势', state)).toMatchObject({ countryCode: 'DE', explicitCountry: true });
    expect(resolveAgentEntities('US price for Mate 80 Pro', state)).toMatchObject({ countryCode: 'US', explicitCountry: true });
    expect(buildFilterPatch('usd', state)).toEqual({ currency: 'usd' });
    expect(buildFilterPatch('RU 价格', state).countryCode).toBe('RU');
    expect(classifyIntent('RU 价格')).toBe('query');
    // 中文别名照旧
    expect(resolveAgentEntities('南非价格趋势', state)).toMatchObject({ countryCode: 'ZA', explicitCountry: true });
  });

  it('大小写混合 / 小写的国家码不再算显式（如实回落当前国家，不猜）', () => {
    expect(resolveAgentEntities('ru 价格', state).explicitCountry).toBe(false);
    expect(resolveAgentEntities('Fr 价格趋势', state).explicitCountry).toBe(false);
    // 两侧是字母时仍不算（MY 在「comMY」里）
    expect(resolveAgentEntities('xMY price', state).explicitCountry).toBe(false);
  });
});

// 2026-11-30 独立评审 m12：国家码的左界是「非字母」而不是「非字母数字」——`12GB` 里的 GB
// 前面是数字，照样命中（「红米 K80 12GB 价格」把国家切到英国）。基线同样命中，不是回归。
describe('m12 · 紧跟在数字后面的两个大写字母不是国家码', () => {
  it.each(['红米 K80 12GB 价格', 'Pura 90s 8GB+256GB 价格趋势', '256GB 版本多少钱', 'MX5 价格', '8GB ROM 的机型'])(
    '%s：不产出 countryCode', (text) => {
      expect(resolveAgentEntities(text, state).explicitCountry, text).toBe(false);
      expect(resolveAgentEntities(text, state).countryCode, text).toBe('RU');
      expect(buildFilterPatch(text, state).countryCode, text).toBeUndefined();
    },
  );

  it('真正的国家码不受影响：两侧是空白 / 标点 / 行首行尾', () => {
    for (const text of ['GB 价格趋势', '看 DE,FR 的价格', '(US) 价格', '价格趋势 TR', 'ZA、MX 对比']) {
      expect(resolveAgentEntities(text, state).explicitCountry, text).toBe(true);
    }
  });
});
