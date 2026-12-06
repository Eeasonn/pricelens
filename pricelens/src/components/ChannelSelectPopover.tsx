// ============================================================
// 取价平台选择浮层（2026-12-04 审计修复 D-12 / D-10 / D-13）：
// 2026-12-01 数据重构后一个国家每个平台只有一条渠道（渠道名 = 平台名），事实行没有
// 店铺 / 卖家。原「平台 → 渠道 → 卖家」三级级联里，后两列一列与平台同名、一列只有一行
// 「—」，这里收敛成平台单层：
//   顶部搜索行（按平台名过滤；无命中给「没有匹配的平台」和「清除搜索」）；
//   点平台行 = 固定到该平台（onPick({ platforms: [p], shopIds: [] })），当前平台行高亮；
//   withAuto 时底部有「自动」胶囊 = 国家默认平台的最低在架价（onPick(null)），
//   默认平台行带「默认」小徽标。
// 入口：① 图例产品药丸上方的平台小药丸（BrandLegendStrip，产品级，带「自动」）——稳定版
//   价格页自 2026-11-05 起不渲染该入口（见 stableGlobalPlatform.test）；
//   ② 多平台对比里平台 chip 行尾的筛选小图标（PlatformCompareView，改选该线的平台，无「自动」）。
// ============================================================
import { useEffect, useMemo, useState } from 'react';
import { Input, Tooltip } from 'antd';
import { QuestionCircleOutlined, SearchOutlined } from '@ant-design/icons';
import { defaultPlatformOf } from '../dataModel/aggregate';
import { dimChannel } from '../data';
import { color, fontSize, radius, selectSoft, selectSoftInk, space } from '../theme/tokens';
import { autoColumnWidth, CascadePanel, measureText } from './ProductCascader';
import type { CascadeRowItem } from './ProductCascader';
import type { PlatformSelection } from '../state/filtersTypes';
import { useNarrowViewport } from '../state/useNarrowViewport';
import { useConfigVersion } from '../state/benchmark';
import { searchPlatforms } from './shopSearch';

/** 「自动」的说明（与口径说明弹窗第二节同一句） */
const AUTO_HINT = '自动 = 国家默认平台的最低在架价';

/** 「默认」小徽标（selectSoft 浅蓝底）：标出国家默认平台——「自动」取的就是它 */
function DefaultBadge() {
  return (
    <span
      style={{
        fontSize: fontSize.caption,
        lineHeight: '16px',
        padding: '0 5px',
        borderRadius: radius.pill,
        background: selectSoft,
        color: selectSoftInk,
        flexShrink: 0,
      }}
    >
      默认
    </span>
  );
}

/** 「自动」开关胶囊 + 问号说明（Eason：类似匹配竞品的胶囊 + 问号说明） */
function AutoTogglePill({ pressed, onClick }: { pressed: boolean; onClick: () => void }) {
  return (
    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
      <button
        type="button"
        aria-pressed={pressed}
        aria-label={`自动取价：${AUTO_HINT}`}
        onClick={() => !pressed && onClick()}
        className="lpl-hit"
        style={{
          position: 'relative',
          display: 'inline-flex',
          alignItems: 'center',
          justifyContent: 'center',
          height: 20,
          padding: '0 10px',
          borderRadius: radius.pill,
          fontSize: 11,
          fontWeight: 600,
          color: pressed ? selectSoftInk : color.body,
          background: pressed ? selectSoft : color.canvas,
          border: `1px solid ${pressed ? 'rgba(0, 112, 243, 0.35)' : color.hairline}`,
          cursor: pressed ? 'default' : 'pointer',
          whiteSpace: 'nowrap',
          flexShrink: 0,
        }}
      >
        自动
      </button>
      <Tooltip title={AUTO_HINT} trigger="click">
        <button
          type="button"
          aria-label="口径说明"
          className="lpl-hit"
          style={{ position: 'relative', display: 'inline-flex', alignItems: 'center', cursor: 'pointer', flexShrink: 0, color: color.mute }}
        >
          <QuestionCircleOutlined style={{ fontSize: 11 }} />
        </button>
      </Tooltip>
    </span>
  );
}

export default function ChannelSelectPopover({
  cc,
  skuIds,
  current,
  onPick,
  withAuto = false,
}: {
  cc: string;
  skuIds: string[];
  /** 当前口径：null = 自动（只有带「自动」胶囊的入口会出现） */
  current: PlatformSelection | null;
  onPick: (sel: PlatformSelection | null) => void;
  /** 是否显示底部「自动」胶囊；缺省不显示（多平台对比的 chip 改选没有「自动」口径） */
  withAuto?: boolean;
}) {
  const narrow = useNarrowViewport();
  const configVersion = useConfigVersion();
  const defaultPlatform = useMemo(() => (withAuto ? defaultPlatformOf(cc) : null), [withAuto, cc, configVersion]);

  const isAuto = current == null || ((current.platforms?.length ?? 0) === 0 && (current.shopIds?.length ?? 0) === 0);
  // 当前固定的平台：平台级口径取 platforms[0]；旧链接带的店铺级口径（shopIds）折算到所属平台，只用于高亮
  const selectedPlatform = useMemo(() => {
    if (isAuto || !current) return null;
    const shopId = current.shopIds?.[0];
    if (shopId) return dimChannel.find((c) => c.channel_id === shopId)?.platform ?? null;
    return current.platforms?.[0] ?? null;
  }, [current, isAuto, configVersion]);

  // 搜索词。重置依赖按内容签名而非数组引用：skuIds 若来自内联数组（每次渲染新引用），
  // 弹层打开期间父组件任何 re-render 都会触发重置、清空用户已输入的搜索词；内容真变（切产品）才重置
  const [query, setQuery] = useState('');
  const skuKey = skuIds.join('|');
  useEffect(() => {
    setQuery('');
  }, [cc, skuKey]);

  const shown = useMemo(() => searchPlatforms(cc, query), [cc, query, configVersion]);
  const badgeW = measureText('默认') * (fontSize.caption / 13) + 10 + space.xs; // 0 5px 左右 padding + gap
  const items: CascadeRowItem[] = shown.map((p) => ({
    key: p,
    label: p,
    active: selectedPlatform === p,
    onLabelClick: () => onPick({ platforms: [p], shopIds: [] }),
    trailing: p === defaultPlatform ? <DefaultBadge /> : undefined,
  }));

  const panelWidth = narrow ? 'min(420px, calc(100vw - 48px))' : undefined;
  return (
    <div style={{ width: panelWidth, maxWidth: '100%', minWidth: 0 }}>
      <div style={{ padding: `8px ${space.md}px 6px`, borderBottom: `1px solid ${color.hairline}` }}>
        <Input
          size={narrow ? 'middle' : 'small'}
          allowClear
          prefix={<SearchOutlined style={{ color: color.mute }} />}
          placeholder="搜索平台"
          aria-label="搜索平台"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          style={{ height: narrow ? 44 : 24, fontSize: narrow ? fontSize.bodySm : fontSize.caption }}
        />
      </div>
      {items.length > 0 ? (
        <CascadePanel
          open
          fill={narrow}
          rowHeight={narrow ? 44 : undefined}
          columns={[{ items, width: narrow ? undefined : autoColumnWidth(items, { extraW: badgeW, min: 160, max: 320 }) }]}
        />
      ) : (
        // 搜索无命中：说明「没有匹配的平台」并给清除入口（此前只有通用的「暂无数据」）
        <div role="status" style={{ display: 'flex', alignItems: 'center', gap: space.sm, padding: space.md, fontSize: fontSize.caption, color: color.mute }}>
          没有匹配的平台
          <button
            type="button"
            onClick={() => setQuery('')}
            style={{ display: 'inline-flex', alignItems: 'center', height: 20, padding: '0 6px', border: 'none', borderRadius: radius.control, background: 'transparent', color: color.link, fontSize: fontSize.caption, cursor: 'pointer' }}
          >
            清除搜索
          </button>
        </div>
      )}
      {withAuto && (
        <div style={{ padding: `6px ${space.md}px`, borderTop: `1px solid ${color.hairline}` }}>
          <AutoTogglePill pressed={isAuto} onClick={() => onPick(null)} />
        </div>
      )}
    </div>
  );
}
