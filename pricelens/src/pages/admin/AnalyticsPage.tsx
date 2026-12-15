// ============================================================
// 数据管理台 · 访问运营（admin 专属）：
//  · 顶部：时间范围（近 7/30/90 天）+ 刷新 + 导出 CSV + 局域网共享地址条（一键复制）。
//  · 5 枚紧凑 KPI 卡（总访问量 PV / 独立访客 UV / 今日访问与访客 / 近 7 日活跃人数 / 登录与导出）。
//  · 轻量 SVG 日趋势图（柱 = PV，折线 = UV，悬停读数，全 Inter + tnum）。
//  · 双栏排行：左 = 按访客统计（谁在看），右 = 按国家（中文名）与按页面模块热度。
//  · 底部：最近访问明细表（按事件类型与关键词筛选）。
// ============================================================
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Alert, App, Button, Empty, Input, Segmented, Select, Space, Spin, Table, Tooltip } from 'antd';
import { CopyOutlined, DownloadOutlined, GlobalOutlined, ReloadOutlined, SearchOutlined } from '@ant-design/icons';
import {
  analyticsExportUrl,
  apiErrorText,
  downloadExport,
  fetchAnalyticsSummary,
  fetchServerInfo,
  type AnalyticsSummary,
  type ServerInfo,
} from '../../data/adminApi';
import { ROLE_LABELS } from '../../access/role';
import { color, radius, selectAccent, selectSoft, selectSoftInk, space } from '../../theme/tokens';
import { AdminPageHeader, AdminProvider, StatusTag, adminFont, countryNameOf, formatInt, formatTs, numStyle, roleLabelOf, type TagTone } from './adminUi';

const EVENT_TYPE_META: Record<string, { label: string; tone: TagTone }> = {
  pageview: { label: '页面访问', tone: 'neutral' },
  login_ok: { label: '登录成功', tone: 'ok' },
  login_fail: { label: '登录失败', tone: 'error' },
  export: { label: '数据导出', tone: 'new' },
  import: { label: '数据导入', tone: 'new' },
  write: { label: '数据修改', tone: 'warn' },
};

async function copyText(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    /* 回退 */
  }
  try {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand('copy');
    document.body.removeChild(ta);
    return ok;
  } catch {
    return false;
  }
}

/** 轻量 SVG 每日 PV（柱）+ UV（折线）趋势图 */
function DailyTrendSvg({ data }: { data: AnalyticsSummary['daily'] }) {
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);
  // 「逐日明细」：触屏与读屏用户没有悬停，给出一张可展开的逐日小表（2026-12-04 审计 C-65）
  const [showTable, setShowTable] = useState(false);
  if (!data.length) return <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="该时间范围内暂无访问记录" />;

  const W = 820;
  const H = 180;
  const padL = 38;
  const padR = 38;
  const padT = 18;
  const padB = 26;
  const plotW = W - padL - padR;
  const plotH = H - padT - padB;

  const maxPv = Math.max(1, ...data.map((d) => d.views));
  const maxUv = Math.max(1, ...data.map((d) => d.uniqueUsers));
  const pvTicks = maxPv <= 1 ? [0, maxPv] : [...new Set([0, Math.round(maxPv / 2), maxPv])];
  const uvTicks = maxUv <= 1 ? [0, maxUv] : [...new Set([0, Math.round(maxUv / 2), maxUv])];
  const stepX = plotW / Math.max(1, data.length);
  const barW = Math.max(4, Math.min(20, stepX * 0.56));

  const yPvOf = (v: number): number => padT + plotH - (v / maxPv) * plotH;
  const yUvOf = (v: number): number => padT + plotH - (v / maxUv) * plotH;
  const xCenter = (i: number): number => padL + stepX * i + stepX / 2;

  const uvPoints = data.map((d, i) => `${xCenter(i).toFixed(1)},${yUvOf(d.uniqueUsers).toFixed(1)}`).join(' ');
  const labelStride = data.length <= 10 ? 1 : data.length <= 31 ? 5 : 10;
  const hovered = hoverIdx != null ? data[hoverIdx] : null;

  return (
    <div>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 6, minHeight: 20 }}>
        <Space size={space.md} style={{ fontSize: adminFont.note, color: color.mute }}>
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
            <span style={{ width: 10, height: 10, borderRadius: 2, background: selectSoft, border: `1px solid ${selectAccent}` }} />
            访问量 PV（左轴）
          </span>
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
            <span style={{ width: 12, height: 2, background: color.ink }} />
            独立访客 UV（右轴）
          </span>
        </Space>
        {hovered ? (
          <span className="tnum" style={{ fontSize: adminFont.note, color: color.ink }}>
            {hovered.date} · PV {formatInt(hovered.views)} · UV {formatInt(hovered.uniqueUsers)} · 登录 {formatInt(hovered.logins)} · 导出 {formatInt(hovered.exports)}
          </span>
        ) : (
          <span style={{ fontSize: adminFont.note, color: color.mute }}>悬停查看当日明细</span>
        )}
      </div>
      <svg
        viewBox={`0 0 ${W} ${H}`}
        style={{ width: '100%', height: 180, display: 'block', fontVariantNumeric: 'tabular-nums', outline: 'none' }}
        role="img"
        // 图可聚焦：聚焦落到最后一天，← / → 逐日移动，读数与悬停同一处（审计 C-65）
        tabIndex={0}
        aria-label={`${hovered ? `${hovered.date}，访问量 ${formatInt(hovered.views)}，独立访客 ${formatInt(hovered.uniqueUsers)}，登录 ${formatInt(hovered.logins)}，导出 ${formatInt(hovered.exports)}。` : ''}每日访问量与独立访客趋势图，共 ${data.length} 天；聚焦后用左右方向键逐日查看`}
        onFocus={() => setHoverIdx((i) => i ?? data.length - 1)}
        onBlur={() => setHoverIdx(null)}
        onKeyDown={(e) => {
          if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
          e.preventDefault();
          setHoverIdx((i) => {
            const cur = i ?? data.length - 1;
            return e.key === 'ArrowLeft' ? Math.max(0, cur - 1) : Math.min(data.length - 1, cur + 1);
          });
        }}
        onMouseLeave={() => setHoverIdx(null)}
      >
        {/* 水平参考线与左轴 PV 刻度 */}
        {pvTicks.map((tv) => {
          const y = yPvOf(tv);
          return (
            <g key={`pv-tick-${tv}`}>
              <line x1={padL} x2={W - padR} y1={y} y2={y} stroke={color.hairline} strokeWidth={1} />
              <text x={padL - 6} y={y + 3} textAnchor="end" fontSize={10} fill={color.mute}>
                {formatInt(tv)}
              </text>
            </g>
          );
        })}

        {/* 右轴 UV 独立刻度 */}
        {uvTicks.map((tv) => (
          <text key={`uv-tick-${tv}`} x={W - padR + 6} y={yUvOf(tv) + 3} textAnchor="start" fontSize={10} fill={color.ink}>
            {formatInt(tv)}
          </text>
        ))}

        {/* PV 柱 */}
        {data.map((d, i) => {
          const cx = xCenter(i);
          const y = yPvOf(d.views);
          const h = Math.max(0, padT + plotH - y);
          const active = hoverIdx === i;
          return (
            <g key={d.date} onMouseEnter={() => setHoverIdx(i)} style={{ cursor: 'default' }}>
              <rect x={padL + stepX * i} y={padT} width={stepX} height={plotH} fill={active ? color.canvasSoft2 : 'transparent'} opacity={0.6} />
              <rect
                x={cx - barW / 2}
                y={y}
                width={barW}
                height={h}
                rx={2}
                fill={active ? selectAccent : selectSoft}
                stroke={selectAccent}
                strokeWidth={0.75}
              />
              {(i % labelStride === 0 || i === data.length - 1) && (
                <text x={cx} y={H - 8} textAnchor="middle" fontSize={10} fill={color.mute}>
                  {d.date.slice(5)}
                </text>
              )}
            </g>
          );
        })}

        {/* UV 折线与圆点（独立右轴刻度） */}
        {data.length > 1 && <polyline fill="none" stroke={color.ink} strokeWidth={1.6} points={uvPoints} pointerEvents="none" />}
        {data.map((d, i) => (
          <circle
            key={`uv-${d.date}`}
            cx={xCenter(i)}
            cy={yUvOf(d.uniqueUsers)}
            r={hoverIdx === i ? 3.5 : 2.2}
            fill={color.canvas}
            stroke={color.ink}
            strokeWidth={1.5}
            pointerEvents="none"
          />
        ))}
      </svg>
      <button
        type="button"
        aria-expanded={showTable}
        onClick={() => setShowTable((v) => !v)}
        style={{ marginTop: 4, border: 'none', background: 'transparent', padding: 0, fontSize: adminFont.note, color: color.link, cursor: 'pointer' }}
      >
        {showTable ? '收起逐日明细' : '逐日明细'}
      </button>
      {showTable && (
        <table data-testid="analytics-daily-table" style={{ marginTop: 4, borderCollapse: 'collapse', fontSize: adminFont.note }}>
          <caption style={{ textAlign: 'left', color: color.mute, padding: '2px 0' }}>每日访问量与独立访客</caption>
          <thead>
            <tr>
              {['日期', '访问量', '独立访客', '登录', '导出'].map((h) => (
                <th key={h} scope="col" style={{ textAlign: 'left', padding: '2px 8px 2px 0', fontWeight: 500, color: color.mute, borderBottom: `1px solid ${color.hairline}` }}>{h}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {data.map((d) => (
              <tr key={d.date} style={{ borderBottom: `1px solid ${color.hairline}` }}>
                <th scope="row" className="tnum" style={{ textAlign: 'left', padding: '2px 8px 2px 0', fontWeight: 500, color: color.ink }}>{d.date}</th>
                <td className="tnum" style={{ padding: '2px 8px 2px 0' }}>{formatInt(d.views)}</td>
                <td className="tnum" style={{ padding: '2px 8px 2px 0' }}>{formatInt(d.uniqueUsers)}</td>
                <td className="tnum" style={{ padding: '2px 8px 2px 0' }}>{formatInt(d.logins)}</td>
                <td className="tnum" style={{ padding: '2px 8px 2px 0' }}>{formatInt(d.exports)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}

export default function AnalyticsPage() {
  const { message } = App.useApp();
  // 默认看最近 7 天，避免 30 天空窗大面积归零
  const [days, setDays] = useState<number>(7);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [summary, setSummary] = useState<AnalyticsSummary | null>(null);
  const [serverInfo, setServerInfo] = useState<ServerInfo | null>(null);

  // 访客表筛选
  const [userRoleFilter, setUserRoleFilter] = useState<string>('');
  const [userSearch, setUserSearch] = useState('');

  // 明细表筛选
  const [eventTypeFilter, setEventTypeFilter] = useState<string>('');
  const [eventSearch, setEventSearch] = useState('');
  const reqIdRef = useRef(0);

  const load = useCallback(async (rangeDays: number) => {
    const seq = ++reqIdRef.current;
    setLoading(true);
    setError(null);
    // 切换统计范围时先清掉旧范围数据，避免加载中或失败时「旧数字配新范围说明」（C-63）
    setSummary((prev) => (prev && prev.days === rangeDays ? prev : null));
    try {
      const sum = await fetchAnalyticsSummary(rangeDays);
      if (seq !== reqIdRef.current) return;
      setSummary(sum);
    } catch (e) {
      if (seq !== reqIdRef.current) return;
      setSummary(null);
      setError(apiErrorText(e));
    } finally {
      if (seq === reqIdRef.current) setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load(days);
    return () => {
      reqIdRef.current += 1;
    };
  }, [days, load]);

  // 服务器信息与时间范围无关：只取一次（此前每换一次范围都重新请求，审计 C-65）
  useEffect(() => {
    let alive = true;
    fetchServerInfo()
      .then((info) => {
        if (alive) setServerInfo(info);
      })
      .catch(() => {
        /* 局域网地址条读不到不影响统计 */
      });
    return () => {
      alive = false;
    };
  }, []);

  const handleCopy = async (url: string): Promise<void> => {
    const ok = await copyText(url);
    if (ok) message.success(`已复制地址：${url}`);
    else message.warning('浏览器阻止了剪贴板访问，请手动选中复制');
  };

  const filteredUsers = useMemo(() => {
    const list = summary?.byUser ?? [];
    const q = userSearch.trim().toLowerCase();
    return list.filter((u) => {
      if (userRoleFilter && u.role !== userRoleFilter) return false;
      if (!q) return true;
      return (
        u.user.toLowerCase().includes(q) ||
        (u.displayName ?? '').toLowerCase().includes(q) ||
        (u.lastIp ?? '').toLowerCase().includes(q) ||
        countryNameOf(u.topCountry ?? '').toLowerCase().includes(q)
      );
    });
  }, [summary, userRoleFilter, userSearch]);

  const filteredRecent = useMemo(() => {
    const list = summary?.recent ?? [];
    const q = eventSearch.trim().toLowerCase();
    return list.filter((ev) => {
      if (eventTypeFilter && ev.type !== eventTypeFilter) return false;
      if (!q) return true;
      return (
        (ev.user ?? '').toLowerCase().includes(q) ||
        (ev.page ?? '').toLowerCase().includes(q) ||
        (ev.ip ?? '').toLowerCase().includes(q) ||
        countryNameOf(ev.country ?? '').toLowerCase().includes(q) ||
        (ev.detail ?? '').toLowerCase().includes(q)
      );
    });
  }, [summary, eventTypeFilter, eventSearch]);

  const totals = summary?.totals;
  const loadedDays = summary?.days ?? null;
  const kpis = [
    {
      label: '总访问量 PV',
      value: totals ? formatInt(totals.totalViews) : '—',
      sub: totals ? `独立 IP ${formatInt(totals.uniqueIps)}` : '',
    },
    {
      label: '独立访客 UV',
      value: totals ? formatInt(totals.uniqueUsers) : '—',
      sub: loadedDays != null ? `近 ${loadedDays} 天去重账号` : '',
    },
    {
      label: '今日访问 / 访客',
      value: totals ? `${formatInt(totals.todayViews)} / ${formatInt(totals.todayUsers)}` : '—',
      sub: '今日 PV / UV',
    },
    {
      label: '近 7 日活跃人数',
      value: totals ? formatInt(totals.activeUsers7d) : '—',
      sub: '近 7 天至少访问 1 次',
    },
    {
      label: '登录 / 导出次数',
      value: totals ? `${formatInt(totals.totalLogins)} / ${formatInt(totals.totalExports)}` : '—',
      sub: totals ? `登录失败 ${formatInt(totals.failedLogins)} 次` : '',
    },
  ];

  const maxCountryViews = Math.max(1, ...(summary?.byCountry ?? []).map((c) => c.views));
  const maxPageViews = Math.max(1, ...(summary?.byPage ?? []).map((p) => p.views));

  return (
    <AdminProvider>
      <div className="lpl-admin-page">
        <AdminPageHeader
          title="访问运营"
          meta={`近 ${days} 天`}
          extra={
            <Space size={space.xs} wrap>
              <Segmented
                size="small"
                aria-label="统计范围"
                value={days}
                onChange={(v) => setDays(Number(v))}
                options={[
                  { label: '近 7 天', value: 7 },
                  { label: '近 30 天', value: 30 },
                  { label: '近 90 天', value: 90 },
                ]}
              />
              <Button size="small" icon={<ReloadOutlined />} loading={loading} onClick={() => void load(days)}>
                刷新
              </Button>
              <Button
                size="small"
                icon={<DownloadOutlined />}
                disabled={!!error || loading}
                onClick={() => {
                  void downloadExport(analyticsExportUrl(days), `访问记录-近${days}天.csv`).catch((e) => {
                    message.error(apiErrorText(e));
                  });
                }}
              >
                导出访问记录 CSV
              </Button>
            </Space>
          }
        />

        {/* 内网共享地址 + 5 枚 KPI + 每日趋势 */}
        <section className="lpl-admin-section">
          {serverInfo && (
            <div
              data-testid="analytics-lan-bar"
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: space.md,
                flexWrap: 'wrap',
                padding: `${space.sm}px ${space.md}px`,
                marginBottom: space.md,
                borderRadius: radius.control,
                background: color.canvasSoft,
                border: `1px solid ${color.hairline}`,
                fontSize: adminFont.body,
              }}
            >
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, color: color.ink, fontWeight: 600 }}>
                <GlobalOutlined style={{ color: color.link }} />
                {serverInfo.lanUrls.length > 0 ? '内网共享地址' : '当前仅本机访问'}
              </span>
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                <span style={{ color: color.mute }}>本机</span>
                <span className="tnum" style={{ color: color.ink, fontWeight: 500 }}>{serverInfo.localUrl}</span>
                <Button size="small" type="text" icon={<CopyOutlined />} aria-label="复制本机地址" onClick={() => void handleCopy(serverInfo.localUrl)} style={{ height: 20, padding: '0 4px' }} />
              </span>
              {serverInfo.lanUrls.length === 0 ? (
                <span style={{ color: color.mute }}>（需使用局域网共享模式启动才可供同事访问）</span>
              ) : (
                serverInfo.lanUrls.map((url) => (
                  <span key={url} style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                    <span style={{ color: color.mute }}>同 WiFi 局域网同事访问</span>
                    <span className="tnum" style={{ color: selectSoftInk, background: selectSoft, padding: '1px 7px', borderRadius: radius.control, fontWeight: 500 }}>
                      {url}
                    </span>
                    <Button size="small" icon={<CopyOutlined />} onClick={() => void handleCopy(url)}>
                      复制
                    </Button>
                  </span>
                ))
              )}
            </div>
          )}

          {error && <Alert type="error" showIcon message={`访问统计读取失败：${error}`} style={{ marginBottom: space.md }} />}

          {loading && !summary ? (
            <Spin style={{ display: 'block', margin: `${space.xl}px auto` }} />
          ) : (
            <>
              <div
                style={{
                  display: 'grid',
                  gridTemplateColumns: 'repeat(auto-fit, minmax(132px, 1fr))',
                  gap: space.sm,
                  marginBottom: space.base,
                }}
              >
                {kpis.map((k) => (
                  <div
                    key={k.label}
                    style={{
                      padding: `${space.sm + 2}px ${space.md}px`,
                      borderRadius: radius.control,
                      border: `1px solid ${color.hairline}`,
                      background: color.canvas,
                    }}
                  >
                    <div style={{ fontSize: adminFont.note, color: color.mute }}>{k.label}</div>
                    <div className="tnum" style={{ fontSize: 18, fontWeight: 600, color: color.ink, marginTop: 2, lineHeight: '24px' }}>
                      {k.value}
                    </div>
                    <div className="tnum" style={{ fontSize: adminFont.note, color: color.mute, marginTop: 2 }}>
                      {k.sub}
                    </div>
                  </div>
                ))}
              </div>

              <DailyTrendSvg data={summary?.daily ?? []} />
            </>
          )}
        </section>

        {/* 全宽访客排行 */}
        <section className="lpl-admin-section">
          <div className="lpl-admin-section-title">
            <span>按访客统计（谁在看）</span>
            <Space size={space.xs}>
              <Select
                size="small"
                popupMatchSelectWidth={false}
                aria-label="角色筛选"
                value={userRoleFilter}
                onChange={setUserRoleFilter}
                style={{ width: 92 }}
                options={[
                  { value: '', label: '全部角色' },
                  { value: 'admin', label: ROLE_LABELS.admin },
                  { value: 'operator', label: ROLE_LABELS.operator },
                  { value: 'viewer', label: ROLE_LABELS.viewer },
                ]}
              />
              <Input
                allowClear
                size="small"
                prefix={<SearchOutlined style={{ color: color.mute }} />}
                placeholder="账号 / 姓名 / IP"
                aria-label="搜索访客"
                value={userSearch}
                onChange={(e) => setUserSearch(e.target.value)}
                style={{ width: 148 }}
              />
            </Space>
          </div>
          <Table<AnalyticsSummary['byUser'][number]>
            className="lpl-admin-table"
            size="small"
            loading={loading}
            rowKey={(r) => r.user}
            dataSource={filteredUsers}
            pagination={filteredUsers.length > 15 ? { pageSize: 15, showSizeChanger: false } : false}
            scroll={{ x: 'max-content' }}
            locale={{ emptyText: '暂无访客记录' }}
            columns={[
              { title: '账号', dataIndex: 'user', width: 112, render: (v: string) => <span style={{ fontWeight: 500, color: color.ink }}>{v}</span> },
              { title: '显示名', dataIndex: 'displayName', width: 112, ellipsis: true, render: (v: string) => v || '—' },
              { title: '角色', dataIndex: 'role', width: 92, render: (v: string) => <StatusTag tone={v === 'admin' ? 'dirty' : 'neutral'}>{roleLabelOf(v)}</StatusTag> },
              { title: '访问', dataIndex: 'views', width: 72, align: 'right', render: (v: number) => <span className="tnum" style={numStyle}>{formatInt(v)}</span> },
              { title: '登录', dataIndex: 'logins', width: 64, align: 'right', render: (v: number) => <span className="tnum" style={numStyle}>{formatInt(v)}</span> },
              { title: '导出', dataIndex: 'exports', width: 64, align: 'right', render: (v: number) => <span className="tnum" style={numStyle}>{formatInt(v)}</span> },
              { title: '最常看国家', dataIndex: 'topCountry', width: 108, render: (v: string) => (v ? countryNameOf(v) : '—') },
              { title: '最近访问', dataIndex: 'lastSeen', width: 164, render: (v: string) => <span className="tnum" style={{ color: color.body }}>{formatTs(v)}</span> },
              { title: '最近 IP', dataIndex: 'lastIp', width: 128, render: (v: string) => <span className="tnum" style={{ color: color.mute }}>{v || '—'}</span> },
            ]}
          />
        </section>

        {/* 并排热度：按国家 + 按页面模块 */}
        <section className="lpl-admin-section">
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(380px, 1fr))', gap: space.lg, alignItems: 'start' }}>
            <div>
              <div className="lpl-admin-section-title">按国家热度</div>
              <Table<AnalyticsSummary['byCountry'][number]>
                className="lpl-admin-table"
                size="small"
                loading={loading}
                rowKey={(r) => r.country}
                dataSource={summary?.byCountry ?? []}
                pagination={false}
                locale={{ emptyText: '暂无国家维度访问' }}
                columns={[
                  { title: '国家', dataIndex: 'country', width: 108, render: (v: string) => countryNameOf(v) },
                  {
                    title: '访问量 PV',
                    dataIndex: 'views',
                    render: (v: number) => (
                      <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                        <div style={{ flex: 1, height: 6, borderRadius: 3, background: color.canvasSoft2, overflow: 'hidden' }}>
                          <div style={{ width: `${Math.round((v / maxCountryViews) * 100)}%`, height: '100%', background: selectAccent }} />
                        </div>
                        <span className="tnum" style={{ width: 42, textAlign: 'right', color: color.ink }}>{formatInt(v)}</span>
                      </div>
                    ),
                  },
                  { title: '访客', dataIndex: 'uniqueUsers', width: 64, align: 'right', render: (v: number) => <span className="tnum" style={numStyle}>{formatInt(v)}</span> },
                ]}
              />
            </div>

            <div>
              <div className="lpl-admin-section-title">按页面模块热度</div>
              <Table<AnalyticsSummary['byPage'][number]>
                className="lpl-admin-table"
                size="small"
                loading={loading}
                rowKey={(r) => r.page}
                dataSource={summary?.byPage ?? []}
                pagination={false}
                locale={{ emptyText: '暂无页面访问记录' }}
                columns={[
                  { title: '页面模块', key: 'page', width: 132, ellipsis: true, render: (_: unknown, r) => r.label || (r.page === 'coverage' ? '产品覆盖（历史）' : r.page) },
                  {
                    title: '访问量 PV',
                    dataIndex: 'views',
                    render: (v: number) => (
                      <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                        <div style={{ flex: 1, height: 6, borderRadius: 3, background: color.canvasSoft2, overflow: 'hidden' }}>
                          <div style={{ width: `${Math.round((v / maxPageViews) * 100)}%`, height: '100%', background: color.ink }} />
                        </div>
                        <span className="tnum" style={{ width: 42, textAlign: 'right', color: color.ink }}>{formatInt(v)}</span>
                      </div>
                    ),
                  },
                  { title: '访客', dataIndex: 'uniqueUsers', width: 64, align: 'right', render: (v: number) => <span className="tnum" style={numStyle}>{formatInt(v)}</span> },
                ]}
              />
            </div>
          </div>
        </section>

        {/* 底部：最近访问明细 */}
        <section className="lpl-admin-section" style={{ borderBottom: 'none' }}>
          <div className="lpl-admin-section-title">
            <span>最近访问明细</span>
            <Space size={space.xs} wrap>
              <Segmented
                size="small"
                aria-label="事件类型筛选"
                value={eventTypeFilter}
                onChange={(v) => setEventTypeFilter(String(v))}
                options={[
                  { label: '全部', value: '' },
                  { label: '页面访问', value: 'pageview' },
                  { label: '登录成功', value: 'login_ok' },
                  { label: '登录失败', value: 'login_fail' },
                  { label: '数据导出', value: 'export' },
                  { label: '数据导入', value: 'import' },
                  { label: '数据修改', value: 'write' },
                ]}
              />
              <Input
                allowClear
                size="small"
                prefix={<SearchOutlined style={{ color: color.mute }} />}
                placeholder="搜索账号 / 国家 / IP / 详情"
                aria-label="搜索访问明细"
                value={eventSearch}
                onChange={(e) => setEventSearch(e.target.value)}
                style={{ width: 204 }}
              />
            </Space>
          </div>
          <Table<AnalyticsSummary['recent'][number]>
            className="lpl-admin-table"
            size="small"
            loading={loading}
            rowKey={(r, i) => `${r.ts}-${r.user}-${r.type}-${i}`}
            dataSource={filteredRecent}
            pagination={{ defaultPageSize: 30, showSizeChanger: false, showTotal: (t) => <span className="tnum">共 {formatInt(t)} 条</span> }}
            locale={{ emptyText: '没有匹配的访问记录' }}
            columns={[
              { title: '时间', dataIndex: 'ts', width: 152, render: (v: string) => <span className="tnum">{formatTs(v)}</span> },
              {
                title: '类型',
                dataIndex: 'type',
                width: 88,
                render: (v: string) => {
                  const meta = EVENT_TYPE_META[v] ?? { label: v || '其他', tone: 'neutral' as TagTone };
                  return <StatusTag tone={meta.tone}>{meta.label}</StatusTag>;
                },
              },
              { title: '账号', dataIndex: 'user', width: 100, render: (v: string) => v || '—' },
              { title: '角色', dataIndex: 'role', width: 82, render: (v: string) => roleLabelOf(v) },
              { title: '页面', dataIndex: 'page', width: 120, ellipsis: true, render: (v: string) => v || '—' },
              { title: '国家', dataIndex: 'country', width: 92, render: (v: string) => (v ? countryNameOf(v) : '—') },
              { title: 'IP', dataIndex: 'ip', width: 118, render: (v: string) => <span className="tnum" style={{ color: color.mute }}>{v || '—'}</span> },
              {
                title: '详情',
                dataIndex: 'detail',
                ellipsis: true,
                render: (v: string) => (v ? <Tooltip title={v}><span>{v}</span></Tooltip> : <span style={{ color: color.mute }}>—</span>),
              },
            ]}
          />
        </section>
      </div>
    </AdminProvider>
  );
}
