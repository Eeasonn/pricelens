// ============================================================
// 共享页头（预警中心重构）：四页统一 64px 铬架——左 = 品牌标记 + 快捷搜索；
// 右 = 管理页签（配置/预警）。价格/量价/定价推演改由筛选栏下的图表页签承接。
// 2026-11-27（PriceAgent 改造）：
// · 品牌名 PriceLens → PriceAgent，品牌标记 = 墨色圆角方块 + 白色 P
//   （PriceAgentMark，与 favicon 同造型）；
// · 「单国家分析」徽标退役（入口不再重复口径文字，国家口径由筛选栏国家选择器表达）；
// · 国家选择器（地区部 → 国家）从页头下移到筛选栏原「产业」槽位——产业不再作为
//   独立筛选控件，并入「产业与产品」选择面板作全局范围开关（见 FilterBar /
//   ProductPickerModal）。
// + 页签当前页墨色下划线指示。配置页的「保存配置」走 extra 插槽。
// 第一百三十七轮：右上角新增问号入口 → 数据口径说明弹窗（取价/默认店铺/
// 比价/销量估算/数据质量等全部处理规则的业务语言说明）。
// 第一百八十二轮（评审落地）：①置灰的「总览」「区域分析」撤出页头（不可用的
// 入口不再长期占据主导航，功能随迭代回归时再上架）②描边按钮页签改安静的文字
// 页签 + 当前页唯一下划线指示，降低控制面板感 ③分析页签与管理页签之间加短
// 竖线轻微分组 ④当前页 aria-current="page" ⑤页头允许换行（窄视口不再横向裁切）。
// 第一百八十五轮（外部 UX 审计落地）：管理页返回入口从「仅站点徽标可点」补上
// 可见的「返回看板」轻量文字按钮——徽标自身不表意，纯图标/文字化名不可发现；
// 文字按钮紧随徽标、同行为（回看板），分析页不显示。
// 2026-12-02（第六轮④，Eason）：上述左侧「返回看板」文字按钮删除——进入管理台后
// 右上角「数据管理」pill 原位替换成「返回看板」（点击回看板，同样 24 高 pill、
// 当前态描边），返回动作不再左右横跳；站点徽标仍可点回看板。
// （第六轮①④）「数据管理」按钮 hover / 聚焦时预热管理台全部 chunk，降低首次点击延迟。
// ============================================================
import { Suspense, lazy, useEffect, useState, type ReactNode } from 'react';
import { App, Dropdown, Form, Input, Modal, Tooltip, type MenuProps } from 'antd';
import { DownOutlined, KeyOutlined, LogoutOutlined, QuestionCircleOutlined, CloudUploadOutlined, CompassOutlined } from '@ant-design/icons';
import { confirmLeave, usePage, type Page } from '../state/PageContext';
import { writeUrlPatch } from '../state/urlSync';
import { hasAdminSurface, isDataToolOnly } from '../appSurface';
const DataHelpModal = lazy(() => import('./DataHelpModal'));
import { openOnboardingTour } from './OnboardingTour';
import PriceAgentMark, { BRAND_NAME } from './PriceAgentMark';
// 2026-12-01（C1-1 / C1-4）：「问 PriceAgent」「预警」入口保留位置、置灰并标「2.0 功能」
// （实现代码已移除，见 ComingSoonEntry）。
import ComingSoonEntry from './ComingSoonEntry';
import { color, fontSize, radius, shadow, space } from '../theme/tokens';
import { canAccessAdmin, ROLE_LABELS } from '../access/role';
import { changeOwnPassword, logout, useAuthSession } from '../auth/session';
import { OPEN_PUBLISH_MODAL_EVENT, noteUnpublishedChanges, setDraftPreviewUrl, useDraftPreview, useUnpublishedChanges } from '../data/packScope';
import { fetchDashboardPublishStatus } from '../data/publishApi';
import { CONFIG_CHANGED_EVENT } from '../state/lplKeys';
import { isServiceMode } from '../data/serviceMode';
import { switchServerPackScope } from '../data/switchPackScope';
import { prefetchAdminSections } from '../surfaces/AdminChunksEntry';
const PublishDashboardModal = lazy(() => import('../surfaces/PublishModalEntry'));
import ShareViewCapsule from './leibox/ShareViewCapsule';

/** 页头只留管理页签。图表内容的切换在筛选栏下方（ChartContentBar）。
 *  量价预测页签已退役（WP6 集成 8.1 Step 3）：预测页入分析壳后，其入口
 *  与当前标识统一在 ChartContentBar——同一页面只允许一处 aria-current。
 *  2026-11-27（演进版退场）：「情报中心」页下线，页签入口随之删除
 *  （稳定版此前即不渲染该入口，DOM 不变）。 */
// 2026-12-03（Eason）：外部不增设额外主导航页签；覆盖总览能力融合进「数据管理 → 产品覆盖」顶部联动区
const TABS: { page: Page; label: string; admin?: boolean }[] = [];

/** 分享胶囊里的视图名：与 `?p=` 的页面一一对应 */
const VIEW_LABELS: Record<Page, string> = { dashboard: '价格走势看板', config: '数据管理台' };

export default function PageHeader({ extra }: { extra?: ReactNode }) {
  const { go, page } = usePage();
  const [helpOpen, setHelpOpen] = useState(false);
  const [helpMounted, setHelpMounted] = useState(false);
  const [publishOpen, setPublishOpen] = useState(false);
  const [publishMounted, setPublishMounted] = useState(false);
  const [pwdOpen, setPwdOpen] = useState(false);
  const [pwdBusy, setPwdBusy] = useState(false);
  const [pwdForm] = Form.useForm<{ oldPassword: string; newPassword: string; confirmPassword: string }>();
  const { message } = App.useApp();
  const session = useAuthSession();
  const serverMode = isServiceMode();
  const adminSurface = hasAdminSurface();
  const dataToolOnly = isDataToolOnly();
  const unpublished = useUnpublishedChanges();
  const draftPreview = useDraftPreview();
  // B0：「数据管理」只对 admin / operator 显示（未登录看不到整站；viewer / 纯看板不显示入口）
  const tabs = TABS.filter((t) => !t.admin || (adminSurface && canAccessAdmin(session?.role ?? null)));
  const managementPage = dataToolOnly || page === 'config';

  useEffect(() => {
    if (!adminSurface || !serverMode || !canAccessAdmin(session?.role ?? null)) return;
    let alive = true;
    const syncPublishFlag = (): void => {
      void fetchDashboardPublishStatus()
        .then((st) => {
          if (!alive || !st) return;
          const pendingRaw = Boolean((st as { hasPendingRawCommit?: boolean }).hasPendingRawCommit);
          noteUnpublishedChanges(Boolean(st.hasUnpublishedChanges || pendingRaw));
        })
        .catch(() => {});
    };
    syncPublishFlag();
    window.addEventListener(CONFIG_CHANGED_EVENT, syncPublishFlag);
    return () => {
      alive = false;
      window.removeEventListener(CONFIG_CHANGED_EVENT, syncPublishFlag);
    };
  }, [adminSurface, serverMode, session?.role, managementPage]);

  const returnToDashboard = (): void => {
    if (!go('dashboard')) return;
    setDraftPreviewUrl(false, { push: false });
    if (unpublished && serverMode) {
      message.info('当前工作层有未发布改动；正式看板显示已发布版本，点击顶栏「有待发布改动」可随时预检或发布');
    }
  };

  useEffect(() => {
    if (helpOpen) setHelpMounted(true);
  }, [helpOpen]);

  useEffect(() => {
    if (publishOpen) setPublishMounted(true);
  }, [publishOpen]);

  useEffect(() => {
    if (!adminSurface || !serverMode || !canAccessAdmin(session?.role ?? null)) return;
    const onOpen = (): void => {
      setPublishMounted(true);
      setPublishOpen(true);
    };
    window.addEventListener(OPEN_PUBLISH_MODAL_EVENT, onOpen);
    return () => window.removeEventListener(OPEN_PUBLISH_MODAL_EVENT, onOpen);
  }, [adminSurface, serverMode, session?.role]);
  const submitPwd = async (): Promise<void> => {
    let vals: { oldPassword: string; newPassword: string };
    try {
      vals = await pwdForm.validateFields();
    } catch {
      return; // 校验失败：行内红字已经说明，不往下走，也不留下未处理的 rejection（审计 D-04）
    }
    setPwdBusy(true);
    try {
      const res = await changeOwnPassword(vals.oldPassword, vals.newPassword);
      if (!res.ok) {
        message.error(res.error);
        return;
      }
      message.success('密码已修改');
      pwdForm.resetFields();
      setPwdOpen(false);
    } finally {
      setPwdBusy(false);
    }
  };
  return (
    <header
      className="lpl-page-header"
      style={{
        minHeight: 52,
        flexShrink: 0,
        background: color.canvas,
        boxShadow: shadow.l1,
        display: 'flex',
        flexWrap: 'wrap',
        alignItems: 'center',
        justifyContent: 'space-between',
        gap: `4px ${space.md}px`,
        padding: `4px ${space.lg}px`,
        boxSizing: 'border-box',
      }}
    >
      <div className="lpl-page-header-main" style={{ display: 'flex', alignItems: 'center', gap: space.md, minWidth: 0 }}>
        {managementPage && !dataToolOnly ? (
          // 管理页的返回入口：站点徽标承担「回看板」（悬停变蓝给出可点反馈）。
          // 第六轮④：右侧「数据管理」pill 已原位替换成「返回看板」（见下方 header-admin），
          // 左侧的轻量文字按钮删除——返回动作只在一处，不再左右横跳。
          <button
            type="button"
            onClick={returnToDashboard}
            title="返回价格走势"
            aria-label="返回价格走势"
            className="lpl-logo-home"
            style={{
              padding: 0,
              border: 'none',
              background: 'transparent',
              font: 'inherit',
              fontSize: fontSize.bodyMd,
              fontWeight: 600,
              color: color.ink,
              cursor: 'pointer',
              transition: 'color 160ms ease',
              display: 'inline-flex',
              alignItems: 'center',
              gap: 8,
            }}
          >
            <PriceAgentMark size={22} />
            {BRAND_NAME}
          </button>
        ) : (
          <span
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 8,
              fontSize: fontSize.bodyMd,
              fontWeight: 600,
              color: color.ink,
              whiteSpace: 'nowrap',
            }}
          >
            <PriceAgentMark size={22} />
            {BRAND_NAME}
            {dataToolOnly && (
              <span
                style={{
                  fontSize: fontSize.caption,
                  fontWeight: 500,
                  color: color.body,
                  background: color.canvasSoft2,
                  border: `1px solid ${color.hairline}`,
                  borderRadius: radius.pill,
                  padding: '1px 8px',
                }}
              >
                数据配置与处理中心
              </span>
            )}
          </span>
        )}
        {tabs.length > 0 && (
          <nav className="lpl-page-nav" aria-label="主视图" style={{ display: 'flex', alignItems: 'center', gap: 16, marginLeft: 8, flexWrap: 'wrap' }}>
            {tabs.map((t) => (
              <button
                key={t.page}
                type="button"
                data-testid={`header-tab-${t.page}`}
                aria-current={page === t.page ? 'page' : undefined}
                onClick={page === t.page ? undefined : () => go(t.page)}
                style={{
                  height: 32,
                  padding: '0 2px',
                  border: 'none',
                  borderBottom: `2px solid ${page === t.page ? color.ink : 'transparent'}`,
                  background: 'transparent',
                  font: 'inherit',
                  fontSize: 13,
                  fontWeight: page === t.page ? 600 : 400,
                  color: page === t.page ? color.ink : color.body,
                  cursor: page === t.page ? 'default' : 'pointer',
                  whiteSpace: 'nowrap',
                }}
              >
                {t.label}
              </button>
            ))}
          </nav>
        )}
      </div>
      <div className="lpl-page-header-actions" style={{ display: 'flex', alignItems: 'center', gap: space.sm, flexWrap: 'wrap' }}>
        {!dataToolOnly && (
          <>
            <ComingSoonEntry
              label={`问 ${BRAND_NAME}`}
              icon={<PriceAgentMark size={14} />}
              style={{ height: 30, padding: '0 10px', border: `1px solid ${color.hairline}`, borderRadius: radius.control, background: color.canvas, fontSize: 12 }}
            />
            <ComingSoonEntry label="预警" />
          </>
        )}
        {extra}
        {!managementPage && !dataToolOnly && session && (
          <Tooltip title="重新查看首次使用交互引导">
            <button
              type="button"
              data-testid="header-onboarding-btn"
              aria-label="使用引导"
              onClick={() => openOnboardingTour()}
              style={{
                height: 24,
                padding: '0 9px',
                border: `1px solid ${color.hairline}`,
                borderRadius: radius.pill,
                background: color.canvas,
                color: color.body,
                font: 'inherit',
                fontSize: fontSize.caption,
                fontWeight: 400,
                cursor: 'pointer',
                whiteSpace: 'nowrap',
                display: 'inline-flex',
                alignItems: 'center',
                gap: 4,
                flexShrink: 0,
              }}
            >
              <CompassOutlined aria-hidden style={{ fontSize: 11, color: color.mute }} />
              <span>使用引导</span>
            </button>
          </Tooltip>
        )}
        <Tooltip title="数据口径说明">
          <button
            type="button"
            aria-label="数据口径说明"
            onClick={() => {
              setHelpMounted(true);
              setHelpOpen(true);
            }}
            style={{
              width: 24,
              height: 24,
              display: 'grid',
              placeItems: 'center',
              border: `1px solid ${color.hairline}`,
              borderRadius: radius.pill,
              background: color.canvas,
              color: color.mute,
              cursor: 'pointer',
              flexShrink: 0,
            }}
          >
            <QuestionCircleOutlined style={{ fontSize: 13 }} />
          </button>
        </Tooltip>
        {!dataToolOnly && session && (
          <ShareViewCapsule
            user={session.user}
            role={session.role}
            viewLabel={VIEW_LABELS[page]}
          />
        )}
        {adminSurface && !managementPage && serverMode && session && canAccessAdmin(session.role ?? null) && unpublished && (
          <button
            type="button"
            data-testid="header-unpublished-pill"
            onClick={() => {
              setPublishMounted(true);
              setPublishOpen(true);
            }}
            title="工作层有尚未发布到正式看板的修改，点击预检或发布"
            style={{
              height: 24,
              padding: '0 10px',
              border: `1px solid ${color.warning}`,
              borderRadius: radius.pill,
              background: color.warningSoft,
              color: color.warningInk,
              font: 'inherit',
              fontSize: fontSize.caption,
              fontWeight: 600,
              cursor: 'pointer',
              whiteSpace: 'nowrap',
              display: 'inline-flex',
              alignItems: 'center',
              gap: 4,
              flexShrink: 0,
            }}
          >
            有待发布改动
          </button>
        )}
        {adminSurface && managementPage && serverMode && session && canAccessAdmin(session.role ?? null) && (
          <button
            type="button"
            data-testid="header-publish-dashboard"
            onClick={() => {
              setPublishMounted(true);
              setPublishOpen(true);
            }}
            title="同步洁净 10 表数据到独立看板或导出离线数据包"
            style={{
              height: 24,
              padding: '0 10px',
              border: `1px solid ${color.ink}`,
              borderRadius: radius.pill,
              background: color.ink,
              color: color.canvas,
              font: 'inherit',
              fontSize: fontSize.caption,
              fontWeight: 600,
              cursor: 'pointer',
              whiteSpace: 'nowrap',
              display: 'inline-flex',
              alignItems: 'center',
              gap: 5,
              flexShrink: 0,
            }}
          >
            <CloudUploadOutlined style={{ fontSize: 11 }} />
            发布到看板
            {unpublished && (
              <span
                data-testid="header-publish-dirty-badge"
                style={{
                  padding: '0 6px',
                  borderRadius: radius.pill,
                  background: color.warningSoft,
                  color: color.warningInk,
                  fontWeight: 600,
                }}
              >
                待发布
              </span>
            )}
          </button>
        )}
        {adminSurface && !dataToolOnly && session && canAccessAdmin(session.role ?? null) && (
          // 第六轮④：管理台内同一枚 pill 原位变「返回看板」（点击回看板，当前态描边不变）；
          // 看板上仍是「数据管理」。hover / 聚焦预热管理台 chunk（第六轮①④）。
          <button
            type="button"
            data-testid="header-admin"
            onMouseEnter={prefetchAdminSections}
            onFocus={prefetchAdminSections}
            onClick={() => {
              if (managementPage) {
                returnToDashboard();
              } else {
                go('config');
              }
            }}
            title={managementPage ? '返回价格走势' : '数据管理'}
            style={{ height: 24, padding: '0 10px', border: `1px solid ${managementPage ? color.ink : color.hairline}`, borderRadius: radius.pill, background: color.canvas, color: managementPage ? color.ink : color.body, font: 'inherit', fontSize: fontSize.caption, fontWeight: managementPage ? 600 : 400, cursor: 'pointer', whiteSpace: 'nowrap', flexShrink: 0 }}
          >
            {managementPage ? '返回看板' : '数据管理'}
          </button>
        )}
        {adminSurface && !dataToolOnly && session && !canAccessAdmin(session.role ?? null) && (
          <button
            type="button"
            data-testid="header-admin-login"
            onClick={() => {
              writeUrlPatch({ p: 'config' });
              void logout();
            }}
            title="使用管理员账号登录以访问数据管理"
            style={{ height: 24, padding: '0 10px', border: `1px solid ${color.hairline}`, borderRadius: radius.pill, background: color.canvas, color: color.body, font: 'inherit', fontSize: fontSize.caption, fontWeight: 400, cursor: 'pointer', whiteSpace: 'nowrap', flexShrink: 0 }}
          >
            管理员登录
          </button>
        )}
        {session && (session.guest && !adminSurface ? (
          <span
            data-testid="header-user"
            aria-label={`当前账号 ${session.user}`}
            title={`角色：${ROLE_LABELS[session.role]}`}
            style={{
              height: 24,
              padding: '0 8px',
              border: `1px solid ${color.hairline}`,
              borderRadius: radius.pill,
              background: color.canvas,
              color: color.body,
              font: 'inherit',
              fontSize: fontSize.caption,
              whiteSpace: 'nowrap',
              display: 'inline-flex',
              alignItems: 'center',
              flexShrink: 0,
            }}
          >
            {session.user}
          </span>
        ) : (
          <Dropdown
            trigger={['click']}
            placement="bottomRight"
            menu={{
              items: [
                {
                  key: 'role',
                  disabled: true,
                  label: (
                    <span style={{ fontSize: 12, color: color.mute }}>
                      {session.user} · {ROLE_LABELS[session.role]}
                    </span>
                  ),
                },
                { type: 'divider' },
                ...(serverMode && !session.guest
                  ? [
                      {
                        key: 'password',
                        icon: <KeyOutlined style={{ fontSize: 12 }} />,
                        label: <span data-testid="header-change-pwd">修改密码</span>,
                        onClick: () => setPwdOpen(true),
                      },
                    ]
                  : []),
                {
                  key: 'logout',
                  icon: <LogoutOutlined style={{ fontSize: 12 }} />,
                  danger: !session.guest,
                  label: session.guest ? '切换管理员登录' : '退出登录',
                  onClick: () => {
                    if (!confirmLeave()) return;
                    void logout();
                  },
                },
              ] as MenuProps['items'],
            }}
          >
            <button
              type="button"
              data-testid="header-user"
              aria-label={`当前账号 ${session.user}`}
              title={`角色：${ROLE_LABELS[session.role]}`}
              style={{
                height: 24,
                padding: '0 8px',
                border: `1px solid ${color.hairline}`,
                borderRadius: radius.pill,
                background: color.canvas,
                color: color.body,
                font: 'inherit',
                fontSize: fontSize.caption,
                cursor: 'pointer',
                whiteSpace: 'nowrap',
                display: 'inline-flex',
                alignItems: 'center',
                gap: 4,
                flexShrink: 0,
              }}
            >
              <span>{session.user}</span>
              <DownOutlined style={{ fontSize: 9, color: color.mute }} />
            </button>
          </Dropdown>
        ))}
      </div>
      {helpMounted && (
        <Suspense fallback={null}>
          <DataHelpModal open={helpOpen} onClose={() => setHelpOpen(false)} />
        </Suspense>
      )}
      {publishMounted && adminSurface && serverMode && session && canAccessAdmin(session.role ?? null) && (
        <Suspense fallback={null}>
          <PublishDashboardModal
            open={publishOpen}
            onClose={() => setPublishOpen(false)}
            onPreviewDraft={() => {
              if (!go('dashboard')) return;
              setPublishOpen(false);
              setDraftPreviewUrl(true, { push: false });
            }}
            onPublished={() => {
              const wasDraft = draftPreview;
              setDraftPreviewUrl(false);
              if (!managementPage && !wasDraft && isServiceMode()) {
                void switchServerPackScope('published');
              }
            }}
          />
        </Suspense>
      )}
      {serverMode && (
        <Modal
          title="修改登录密码"
          open={pwdOpen}
          destroyOnHidden
          width={380}
          confirmLoading={pwdBusy}
          okText="确认修改"
          cancelText="取消"
          onOk={() => void submitPwd()}
          onCancel={() => {
            pwdForm.resetFields();
            setPwdOpen(false);
          }}
        >
          <Form form={pwdForm} layout="vertical" size="small" style={{ marginTop: 8 }}>
            <Form.Item label="原密码" name="oldPassword" rules={[{ required: true, message: '请输入原密码' }]}>
              <Input.Password autoComplete="current-password" placeholder="请输入原密码" />
            </Form.Item>
            <Form.Item
              label="新密码"
              name="newPassword"
              rules={[
                { required: true, min: 6, message: '新密码至少 6 位' },
                {
                  validator(_, value) {
                    if (value && session?.user && String(value).trim() === session.user.trim()) {
                      return Promise.reject(new Error('新密码不能与账号名相同'));
                    }
                    return Promise.resolve();
                  },
                },
              ]}
            >
              <Input.Password autoComplete="new-password" placeholder="至少 6 位字符" />
            </Form.Item>
            <Form.Item
              label="确认新密码"
              name="confirmPassword"
              dependencies={['newPassword']}
              rules={[
                { required: true, message: '请再次输入新密码' },
                ({ getFieldValue }) => ({
                  validator(_, value) {
                    if (!value || getFieldValue('newPassword') === value) return Promise.resolve();
                    return Promise.reject(new Error('两次输入的新密码不一致'));
                  },
                }),
              ]}
            >
              <Input.Password autoComplete="new-password" placeholder="再次输入新密码" />
            </Form.Item>
          </Form>
        </Modal>
      )}
    </header>
  );
}
