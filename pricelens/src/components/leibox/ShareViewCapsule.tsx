// ============================================================
// ShareViewCapsule（借鉴 LeiBox share-invite）
// 页头右上角紧凑 24px「分享」胶囊，点击后平滑展开当前视角链接复制面板：
// · 自动带入当前页面/国家/产品/周次 URL（支持切换本机与局域网共享地址）
// · 展示当前账号角色与局域网三级 RBAC 协作说明
// ============================================================
import { useEffect, useRef, useState } from 'react';
import { App } from 'antd';
import { CheckOutlined, CopyOutlined, ShareAltOutlined } from '@ant-design/icons';
import { ROLE_LABELS } from '../../access/role';
import type { AuthRole } from '../../auth/session';
import { isServiceMode } from '../../data/serviceMode';
import { fetchServerInfo } from '../../data/adminApi';
import { useDraftPreview } from '../../data/packScope';
import { color, fontSize, radius, selectSoft, selectSoftInk } from '../../theme/tokens';
import './leibox.css';

export default function ShareViewCapsule({
  user,
  role,
  viewLabel,
}: {
  user: string;
  role: AuthRole;
  viewLabel: string;
}) {
  const [open, setOpen] = useState(false);
  const [copied, setCopied] = useState(false);
  const [mode, setMode] = useState<'current' | 'lan'>('current');
  const [lanOrigins, setLanOrigins] = useState<string[]>([]);
  const userPickedModeRef = useRef(false);
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const btnRef = useRef<HTMLButtonElement | null>(null);
  const copyTimerRef = useRef<number | null>(null);
  const { message } = App.useApp();
  const serverMode = isServiceMode();
  const draftPreview = useDraftPreview();

  useEffect(() => () => {
    if (copyTimerRef.current != null) window.clearTimeout(copyTimerRef.current);
  }, []);

  // 点击外部或按 Esc 自动收起（捕获阶段拦截 Esc 并阻断冒泡，防止误清图表刷选或退出纠错）
  useEffect(() => {
    if (!open) return;
    const onDocClick = (e: MouseEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        const hadFocus = wrapRef.current?.contains(document.activeElement) ?? false;
        setOpen(false);
        if (hadFocus) btnRef.current?.focus();
      }
    };
    document.addEventListener('mousedown', onDocClick);
    document.addEventListener('keydown', onKey, true);
    return () => {
      document.removeEventListener('mousedown', onDocClick);
      document.removeEventListener('keydown', onKey, true);
    };
  }, [open]);

  // 打开面板且为服务器模式时尝试读取局域网共享地址（失败静默降级为仅当前地址）
  useEffect(() => {
    if (!open || !serverMode || lanOrigins.length > 0) return;
    let cancelled = false;
    fetchServerInfo()
      .then((res) => {
        if (cancelled || !res) return;
        const urls = (res.lanUrls ?? []).filter((u: string) => typeof u === 'string' && u.startsWith('http'));
        if (urls.length) {
          setLanOrigins(urls);
          if (
            !userPickedModeRef.current
            && typeof window !== 'undefined'
            && (window.location.hostname === '127.0.0.1' || window.location.hostname === 'localhost')
          ) {
            setMode('lan');
          }
        }
      })
      .catch(() => {
        /* 静态或离线态静默跳过 */
      });
    return () => {
      cancelled = true;
    };
  }, [open, serverMode, lanOrigins.length]);

  const stripPreviewParam = (rawHref: string): string => {
    if (!rawHref) return rawHref;
    try {
      const u = new URL(rawHref);
      u.searchParams.delete('preview');
      return u.toString();
    } catch {
      return rawHref;
    }
  };

  const currentHref = typeof window !== 'undefined' ? window.location.href : '';
  const shareUrl = (() => {
    if (mode === 'lan' && lanOrigins[0] && typeof window !== 'undefined') {
      try {
        const base = lanOrigins[0].replace(/\/+$/, '');
        return stripPreviewParam(`${base}${window.location.pathname}${window.location.search}${window.location.hash}`);
      } catch {
        return stripPreviewParam(currentHref);
      }
    }
    return stripPreviewParam(currentHref);
  })();

  const copyLink = async (): Promise<void> => {
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(shareUrl);
      } else {
        const ta = document.createElement('textarea');
        ta.value = shareUrl;
        ta.style.position = 'fixed';
        ta.style.opacity = '0';
        document.body.appendChild(ta);
        ta.select();
        document.execCommand('copy');
        document.body.removeChild(ta);
      }
      setCopied(true);
      message.success('当前视角链接已复制');
      if (copyTimerRef.current != null) window.clearTimeout(copyTimerRef.current);
      copyTimerRef.current = window.setTimeout(() => {
        copyTimerRef.current = null;
        setCopied(false);
      }, 1800);
    } catch {
      message.error('复制失败，请手动选中上方地址复制');
    }
  };

  return (
    <div ref={wrapRef} style={{ position: 'relative', flexShrink: 0 }}>
      <button
        ref={btnRef}
        type="button"
        data-testid="header-share-btn"
        aria-expanded={open}
        aria-haspopup="dialog"
        onClick={() => setOpen((v) => !v)}
        title="分享当前视角链接"
        style={{
          height: 24,
          padding: '0 9px',
          border: `1px solid ${open ? color.ink : color.hairline}`,
          borderRadius: radius.pill,
          background: color.canvas,
          color: open ? color.ink : color.body,
          font: 'inherit',
          fontSize: fontSize.caption,
          fontWeight: open ? 600 : 400,
          cursor: 'pointer',
          whiteSpace: 'nowrap',
          display: 'inline-flex',
          alignItems: 'center',
          gap: 5,
        }}
      >
        <ShareAltOutlined style={{ fontSize: 11 }} />
        分享
      </button>

      {open && (
        <div
          data-testid="header-share-popover"
          role="dialog"
          aria-label="分享当前视角"
          className="lpl-share-popover"
          style={{ width: 368, maxWidth: 'calc(100vw - 32px)', padding: 14, zIndex: 900 }}
        >
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 10 }}>
            <div style={{ minWidth: 0 }}>
              <div style={{ fontSize: 13, fontWeight: 600, color: color.ink }}>分享当前视角</div>
              <div style={{ fontSize: 11, color: color.mute, marginTop: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                {viewLabel}
              </div>
            </div>
            <button
              type="button"
              onClick={() => setOpen(false)}
              style={{
                border: `1px solid ${color.hairline}`,
                background: color.canvas,
                color: color.mute,
                borderRadius: radius.pill,
                height: 22,
                padding: '0 8px',
                font: 'inherit',
                fontSize: 11,
                cursor: 'pointer',
                flexShrink: 0,
              }}
            >
              收起
            </button>
          </div>

          {lanOrigins.length > 0 && (
            <div style={{ display: 'flex', gap: 6, marginBottom: 8 }}>
              <button
                type="button"
                onClick={() => {
                  userPickedModeRef.current = true;
                  setMode('current');
                }}
                style={{
                  height: 24,
                  padding: '0 9px',
                  borderRadius: radius.pill,
                  border: `1px solid ${mode === 'current' ? color.link : color.hairline}`,
                  background: mode === 'current' ? selectSoft : color.canvas,
                  color: mode === 'current' ? selectSoftInk : color.body,
                  font: 'inherit',
                  fontSize: 11,
                  fontWeight: mode === 'current' ? 600 : 400,
                  cursor: 'pointer',
                }}
              >
                当前地址
              </button>
              <button
                type="button"
                data-testid="header-share-lan"
                onClick={() => {
                  userPickedModeRef.current = true;
                  setMode('lan');
                }}
                style={{
                  height: 24,
                  padding: '0 9px',
                  borderRadius: radius.pill,
                  border: `1px solid ${mode === 'lan' ? color.link : color.hairline}`,
                  background: mode === 'lan' ? selectSoft : color.canvas,
                  color: mode === 'lan' ? selectSoftInk : color.body,
                  font: 'inherit',
                  fontSize: 11,
                  fontWeight: mode === 'lan' ? 600 : 400,
                  cursor: 'pointer',
                }}
              >
                局域网共享地址
              </button>
            </div>
          )}

          {draftPreview && (
            <div
              data-testid="header-share-draft-note"
              style={{
                marginBottom: 8,
                padding: '5px 8px',
                borderRadius: radius.control,
                background: color.warningSoft,
                color: color.warningInk,
                fontSize: 11,
                lineHeight: '16px',
              }}
            >
              当前处于待发布预检，复制的链接已自动指向正式看板
            </div>
          )}

          <div style={{ display: 'flex', gap: 6, alignItems: 'center', marginBottom: 10 }}>
            <input
              readOnly
              aria-label="分享链接地址"
              data-testid="header-share-url"
              value={shareUrl}
              onFocus={(e) => e.currentTarget.select()}
              style={{
                flex: 1,
                minWidth: 0,
                height: 30,
                padding: '0 9px',
                borderRadius: radius.control,
                border: `1px solid ${color.hairline}`,
                background: color.canvasSoft,
                color: color.body,
                font: 'inherit',
                fontSize: 12,
                outline: 'none',
              }}
            />
            <button
              type="button"
              data-testid="header-share-copy"
              onClick={() => void copyLink()}
              style={{
                height: 30,
                padding: '0 11px',
                borderRadius: radius.control,
                border: `1px solid ${color.ink}`,
                background: color.ink,
                color: color.onPrimary,
                font: 'inherit',
                fontSize: 12,
                fontWeight: 500,
                cursor: 'pointer',
                display: 'inline-flex',
                alignItems: 'center',
                gap: 5,
                whiteSpace: 'nowrap',
              }}
            >
              {copied ? <CheckOutlined style={{ fontSize: 11 }} /> : <CopyOutlined style={{ fontSize: 11 }} />}
              {copied ? '已复制' : '复制'}
            </button>
          </div>

          <div
            style={{
              paddingTop: 8,
              borderTop: `1px solid ${color.hairline}`,
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              fontSize: 11,
              color: color.mute,
            }}
          >
            <span>
              当前登录：<strong style={{ color: color.ink, fontWeight: 600 }}>{user}</strong>（{ROLE_LABELS[role]}）
            </span>
            <span>{serverMode ? '按账号权限访问' : '静态只读链接'}</span>
          </div>
        </div>
      )}
    </div>
  );
}
