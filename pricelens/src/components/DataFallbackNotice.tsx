// ============================================================
// 「当前显示的是内置数据」横幅（2026-12-04 审计修复 E-21）。
// 服务器版启动时没取到服务器数据包、或取到的包被拒收时，页面会静默回落到构建期内置的那份数据——
// 此前回落原因只进控制台，界面里没有任何标志：用户照常出图，看的却是旧数据。
// 这里只在回落期间挂一条常驻提示；之后装载到服务器数据（管理台保存后重取、整页刷新）即消失。
// 横幅固定在顶部，根容器同时让出同高的位置，不遮挡页头。
// ============================================================
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { Alert, Button } from 'antd';
import { dataMeta, dimRegion } from '../data';
import { serverDbHealthWarning, serverPackFallbackReason, type ServerPackFallbackReason } from '../data/serverPackState';
import { CONFIG_CHANGED_EVENT } from '../state/lplKeys';

const TEXT: Record<ServerPackFallbackReason, string> = {
  invalid: '服务器数据包校验未通过，当前显示的是内置数据',
  none: '服务器上还没有数据，当前显示的是内置数据',
  rebuilding: '服务器数据正在重建，暂时显示内置数据，就绪后自动刷新',
  unauthorized: '登录后将自动载入最新服务器数据',
  error: '没有取到服务器数据，当前显示的是内置数据',
};

const EMPTY_SEED_TEXT: Record<ServerPackFallbackReason, string> = {
  invalid: '服务器数据包校验未通过，请联系管理员重新发布看板数据',
  none: '服务器尚无已发布的看板数据（请管理员在数据管理台执行「发布到看板」）',
  rebuilding: '服务器数据正在重建，就绪后自动刷新',
  unauthorized: '登录后将自动载入最新服务器数据',
  error: '无法连接或读取服务器看板数据，请检查服务状态后重试',
};

/** 当前该不该挂横幅：已装载非空服务器数据 = 不挂；否则看启动时记下的回落原因 */
const currentReason = (): ServerPackFallbackReason | null =>
  (dataMeta().source === 'server' && dimRegion.length > 0 ? null : serverPackFallbackReason());

export default function DataFallbackNotice(): ReactNode {
  const [reason, setReason] = useState<ServerPackFallbackReason | null>(currentReason);
  const [dbWarn, setDbWarn] = useState<string | null>(serverDbHealthWarning);
  const [, bump] = useState(0);
  const ref = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const sync = (): void => {
      setReason(currentReason());
      setDbWarn(serverDbHealthWarning());
      bump((n) => n + 1);
    };
    window.addEventListener(CONFIG_CHANGED_EVENT, sync);
    return () => window.removeEventListener(CONFIG_CHANGED_EVENT, sync);
  }, []);

  const visible = dbWarn != null || reason != null;

  // 让位：横幅多高，根容器就留出多高（实测，不写死高度）
  useLayoutEffect(() => {
    const root = document.getElementById('root');
    if (!visible || !root) return;
    const apply = (): void => {
      root.style.paddingTop = `${ref.current?.offsetHeight ?? 0}px`;
    };
    apply();
    window.addEventListener('resize', apply);
    return () => {
      window.removeEventListener('resize', apply);
      root.style.paddingTop = '';
    };
  }, [visible]);

  if (!visible) return null;
  const hasBuiltinSeed = dimRegion.length > 0;
  const msg = dbWarn ?? (hasBuiltinSeed ? TEXT[reason!] : EMPTY_SEED_TEXT[reason!]);
  const showRetry = dbWarn != null
    ? true
    : !hasBuiltinSeed
      ? reason !== 'unauthorized'
      : reason === 'error' || reason === 'none' || reason === 'invalid';

  return (
    <div ref={ref} data-testid="data-fallback-notice" style={{ position: 'fixed', top: 0, left: 0, right: 0, zIndex: 900 }}>
      <Alert
        banner
        type="warning"
        showIcon
        role="alert"
        message={msg}
        action={
          showRetry ? (
            <Button
              size="small"
              data-testid="data-fallback-retry"
              onClick={() => window.location.reload()}
            >
              重试
            </Button>
          ) : undefined
        }
      />
    </div>
  );
}
