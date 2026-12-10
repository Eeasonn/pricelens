#!/usr/bin/env python3
"""
PriceAgent 1.0 Web PRD — 全自动实机静图（2× WebP）+ 交互动图（循环 H.264 MP4 + 封面）采集脚本（2026-12-11 全量对齐版）。

安全保证：
- 将 pricelens/server/data 复制到临时沙盒目录，在独立端口（8391）启动临时 server.py，
  绝不触碰 8321 / 8322 或主工作区数据文件，结束自动清理临时进程与目录。
- 所有动图录制时注入轻量虚拟鼠标指针与点击水波纹反馈，便于读者一眼看清点击落点。
- 同步量测每个热点截图上真实控件的百分比坐标（measured_spots.json），供 HotspotMap 精准落点。
"""
import json
import os
import shutil
import subprocess
import sys
import tempfile
import time
import urllib.request
from pathlib import Path

from playwright.sync_api import sync_playwright

REPO_ROOT = Path(__file__).resolve().parents[2]
PRD_ROOT = REPO_ROOT / "prd-site"
MEDIA_ROOT = PRD_ROOT / "docs" / "public" / "media"
SHOTS_DIR = MEDIA_ROOT / "shots"
DEMOS_DIR = MEDIA_ROOT / "demos"
SPOTS_JSON = PRD_ROOT / "scripts" / "measured_spots.json"

PORT = 8391
BASE_URL = f"http://127.0.0.1:{PORT}"
SHOT_VP = {"width": 1440, "height": 900}
DEMO_VP = {"width": 1280, "height": 800}

CURSOR_INIT_JS = """
(() => {
  if (window.__prdCursorInstalled) return;
  window.__prdCursorInstalled = true;
  const setup = () => {
    if (!document.body || document.getElementById('__prd-cursor')) return;
    const style = document.createElement('style');
    style.textContent = `
      #__prd-cursor {
        position: fixed;
        left: -60px;
        top: -60px;
        width: 18px;
        height: 18px;
        border-radius: 999px;
        background: rgba(23, 23, 23, 0.88);
        border: 2.5px solid #ffffff;
        box-shadow: 0 2px 10px rgba(0,0,0,0.32);
        pointer-events: none;
        z-index: 2147483647;
        transform: translate(-50%, -50%);
        transition: left 240ms cubic-bezier(.22,.9,.36,1), top 240ms cubic-bezier(.22,.9,.36,1), transform 120ms ease;
      }
      #__prd-cursor.down {
        transform: translate(-50%, -50%) scale(0.8);
        background: #0070f3;
      }
      .__prd-ripple {
        position: fixed;
        width: 14px;
        height: 14px;
        border-radius: 999px;
        border: 2.5px solid #0070f3;
        background: rgba(0, 112, 243, 0.22);
        pointer-events: none;
        z-index: 2147483646;
        transform: translate(-50%, -50%) scale(0.6);
        animation: __prdRipple 520ms ease-out forwards;
      }
      @keyframes __prdRipple {
        0% { opacity: 0.95; transform: translate(-50%, -50%) scale(0.6); }
        100% { opacity: 0; transform: translate(-50%, -50%) scale(3.4); }
      }
    `;
    document.head.appendChild(style);
    const cur = document.createElement('div');
    cur.id = '__prd-cursor';
    document.body.appendChild(cur);
  };
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', setup);
  } else {
    setup();
  }
  window.__prdMove = (x, y) => {
    setup();
    const el = document.getElementById('__prd-cursor');
    if (el) {
      el.style.left = x + 'px';
      el.style.top = y + 'px';
    }
  };
  window.__prdPulse = (x, y) => {
    setup();
    window.__prdMove(x, y);
    const el = document.getElementById('__prd-cursor');
    if (el) {
      el.classList.add('down');
      setTimeout(() => el.classList.remove('down'), 170);
    }
    const r = document.createElement('div');
    r.className = '__prd-ripple';
    r.style.left = x + 'px';
    r.style.top = y + 'px';
    document.body.appendChild(r);
    setTimeout(() => r.remove(), 550);
  };
})();
"""


def wait_for_server(timeout_s: float = 35.0) -> None:
    deadline = time.time() + timeout_s
    while time.time() < deadline:
        try:
            with urllib.request.urlopen(f"{BASE_URL}/api/ping", timeout=2) as resp:
                if resp.status == 200:
                    return
        except Exception:
            time.sleep(0.3)
    raise RuntimeError(f"Temp server on {BASE_URL} failed to start within {timeout_s}s")


def png_to_webp(png_path: Path, webp_path: Path, width: int = 1440, quality: int = 84) -> None:
    webp_path.parent.mkdir(parents=True, exist_ok=True)
    subprocess.run(
        ["cwebp", "-quiet", "-q", str(quality), "-resize", str(width), "0", str(png_path), "-o", str(webp_path)],
        check=True,
    )


def webm_to_mp4(webm_path: Path, mp4_path: Path, poster_path: Path, trim_start: float = 0.0, crf: int = 24) -> None:
    mp4_path.parent.mkdir(parents=True, exist_ok=True)
    ss_args = ["-ss", f"{max(0.0, trim_start):.2f}"] if trim_start > 0.05 else []
    for try_crf in (crf, crf + 3, crf + 6, crf + 9):
        subprocess.run(
            [
                "ffmpeg", "-y", "-loglevel", "error",
                *ss_args,
                "-i", str(webm_path),
                "-vf", "crop=1280:714:0:0,fps=15",
                "-c:v", "libx264", "-preset", "slow", "-crf", str(try_crf),
                "-pix_fmt", "yuv420p", "-movflags", "+faststart", "-an",
                str(mp4_path),
            ],
            check=True,
        )
        if mp4_path.stat().st_size <= 540 * 1024:
            break
    tmp_png = webm_path.with_suffix(".poster.png")
    subprocess.run(
        ["ffmpeg", "-y", "-loglevel", "error", "-ss", "0.2", "-i", str(mp4_path), "-vframes", "1", str(tmp_png)],
        check=True,
    )
    png_to_webp(tmp_png, poster_path, width=1280, quality=82)
    tmp_png.unlink(missing_ok=True)


def login_and_wait_dashboard(page, query: str = "?c=RU&i=phone&g=week&cur=usd&pt=d&agg=avg") -> None:
    page.goto(f"{BASE_URL}/{query}", wait_until="domcontentloaded")
    page.locator('[data-testid="login-card"], [data-testid="chart-tool-row"]').first.wait_for(
        state="visible", timeout=25000
    )
    if page.locator('[data-testid="login-card"]').is_visible():
        page.locator('input[autocomplete="username"]').fill("admin")
        page.locator('input[autocomplete="current-password"]').fill("123")
        page.locator('[data-testid="login-card"] button[type="submit"]').click()
    page.wait_for_selector('[data-testid="chart-tool-row"]', timeout=25000)
    page.wait_for_timeout(900)


def smooth_click(page, locator, pause_before: float = 0.28, pause_after: float = 0.65) -> None:
    locator.wait_for(state="visible", timeout=12000)
    box = locator.bounding_box()
    if box:
        cx = box["x"] + box["width"] / 2
        cy = box["y"] + box["height"] / 2
        page.evaluate("([x, y]) => window.__prdMove && window.__prdMove(x, y)", [cx, cy])
        page.wait_for_timeout(int(pause_before * 1000))
        page.evaluate("([x, y]) => window.__prdPulse && window.__prdPulse(x, y)", [cx, cy])
    locator.click()
    page.wait_for_timeout(int(pause_after * 1000))


def smooth_hover(page, locator, pause: float = 0.55) -> None:
    locator.wait_for(state="visible", timeout=12000)
    box = locator.bounding_box()
    if box:
        cx = box["x"] + box["width"] / 2
        cy = box["y"] + box["height"] / 2
        page.evaluate("([x, y]) => window.__prdMove && window.__prdMove(x, y)", [cx, cy])
    locator.hover()
    page.wait_for_timeout(int(pause * 1000))


def measure_boxes(page, selectors: dict[str, str], vp_w: int, vp_h: int) -> dict[str, dict[str, float]]:
    out = {}
    for key, sel in selectors.items():
        try:
            loc = page.locator(sel).first
            if loc.is_visible(timeout=1200):
                b = loc.bounding_box()
                if b and b["width"] > 0 and b["height"] > 0:
                    out[key] = {
                        "x": round((b["x"] + b["width"] / 2) / vp_w * 100, 1),
                        "y": round((b["y"] + b["height"] / 2) / vp_h * 100, 1),
                    }
        except Exception:
            pass
    return out


def wait_no_spin(page, timeout_ms: int = 18000) -> None:
    try:
        page.locator(".ant-spin-spinning").first.wait_for(state="hidden", timeout=timeout_ms)
    except Exception:
        pass
    page.wait_for_timeout(350)


def save_shot(page, tmp_dir: Path, name: str, clip=None, full_page: bool = False) -> None:
    png = tmp_dir / f"{name}.png"
    page.screenshot(path=str(png), clip=clip, full_page=full_page)
    png_to_webp(png, SHOTS_DIR / f"{name}.webp", width=1440, quality=84)
    png.unlink(missing_ok=True)
    sz = (SHOTS_DIR / f"{name}.webp").stat().st_size / 1024
    print(f"  [shot] {name}.webp ({sz:.1f} KB)")
    if sz < 6.0:
        raise RuntimeError(f"Captured screenshot {name}.webp looks blank/spinner ({sz:.1f} KB)")


def capture_static_shots(browser, tmp_dir: Path) -> dict:
    print("\n=== Phase A: Capturing 23 Fresh 2× Static WebP Screenshots & Measuring Hotspot Coordinates ===")
    measured = {}
    ctx = browser.new_context(viewport=SHOT_VP, device_scale_factor=2)
    page = ctx.new_page()

    # 00: 登录门（管理员登录 + 访客免密直通）
    page.goto(f"{BASE_URL}/", wait_until="domcontentloaded")
    page.locator('[data-testid="login-card"]').wait_for(state="visible", timeout=20000)
    page.wait_for_timeout(450)
    save_shot(page, tmp_dir, "00-login-guest")
    measured["00-login-guest"] = measure_boxes(
        page,
        {
            "login_submit": '[data-testid="login-card"] button[type="submit"]',
            "login_guest": '[data-testid="login-guest-btn"]',
        },
        SHOT_VP["width"],
        SHOT_VP["height"],
    )

    # 登录进入主看板
    login_and_wait_dashboard(page)

    # 01: 主看板总览（产品组分图 + 统一工具行 + 时间段分析同步 + 默认缺周沿用）
    save_shot(page, tmp_dir, "01-dashboard-overview")
    measured["01-dashboard-overview"] = measure_boxes(
        page,
        {
            "header_share": 'button:has-text("分享")',
            "header_admin": '[data-testid="header-admin"]',
            "header_user": '[data-testid="header-user"]',
            "filter_country": '.lpl-fb .ant-select >> nth=0',
            "filter_picker": '[data-testid="product-picker-entry"]',
            "filter_platform": '.lpl-fb .ant-select >> nth=1',
            "filter_currency": '.lpl-fb .ant-segmented >> nth=0',
            "filter_gran": '.lpl-fb .ant-segmented >> nth=1',
            "filter_time": '.lpl-fb button:has-text("2026W"), .lpl-fb input[value*="2026W"], .lpl-fb .ant-picker',
            "tool_gear": 'button[aria-label="图表显示设置"]',
            "tool_display": '[data-testid="chart-display-basis"]',
            "tool_lineshape": '[data-testid="chart-tool-settings"]',
            "tool_range_sync": '[data-testid="range-sync-toggle"]',
            "tool_pager": '[aria-label="图位翻页"]',
            "tool_legend": '[data-testid="legend-tools-trigger"]',
            "tool_carry": '[data-testid="carry-gap-toggle"]',
            "tool_more": 'button[aria-label="更多显示选项"]',
            "axis_sync": 'button[aria-label="轴同步"]',
            "panel_swap": 'button[aria-label="向后换位"], button[title*="向后换位"]',
            "fab_menu": '[data-testid="floating-quick-trigger"], button[aria-label*="快捷"]',
        },
        SHOT_VP["width"],
        SHOT_VP["height"],
    )

    # 08: 齿轮弹层
    page.locator('button[aria-label="图表显示设置"]').click()
    page.wait_for_timeout(450)
    save_shot(page, tmp_dir, "08-chart-gear-popover")
    page.keyboard.press("Escape")
    page.wait_for_timeout(300)

    # 09: ⋮ 更多菜单
    page.locator('button[aria-label="更多显示选项"]').click()
    page.wait_for_timeout(450)
    save_shot(page, tmp_dir, "09-chart-more-popover")
    page.keyboard.press("Escape")
    page.wait_for_timeout(300)

    # 10: 图例弹层
    page.locator('[data-testid="legend-tools-trigger"]').click()
    page.wait_for_timeout(450)
    save_shot(page, tmp_dir, "10-chart-legend-popover")
    page.keyboard.press("Escape")
    page.wait_for_timeout(300)

    # 11: 区间量尺 + 底卡内切换区间涨跌
    box = page.locator(".price-trend-split-scroll > div").first.bounding_box()
    if box:
        x1 = box["x"] + box["width"] * 0.34
        x2 = box["x"] + box["width"] * 0.72
        y = box["y"] + box["height"] * 0.42
        page.mouse.move(x1, y)
        page.mouse.down()
        page.mouse.move(x2, y, steps=12)
        page.mouse.up()
        page.wait_for_timeout(550)
        chg_btn = page.locator('[data-testid="range-summary-card"] button:has-text("区间涨跌")').first
        if chg_btn.is_visible():
            chg_btn.click()
            page.wait_for_timeout(450)
    save_shot(page, tmp_dir, "11-chart-range-ruler")
    clr = page.locator('button[aria-label="清除时间段选择"]').first
    if clr.is_visible():
        clr.click()
        page.wait_for_timeout(300)

    # 13: 纯「价格明细」（默认靠右最新周 + 分页签/合并 + 完整3行加粗Offer）+ 时点摘要
    page.locator('button[aria-label="更多显示选项"]').click()
    page.wait_for_timeout(300)
    pp_cb = page.locator('label:has-text("时点摘要")').first
    if pp_cb.is_visible():
        pp_cb.click()
        page.wait_for_timeout(450)
    page.keyboard.press("Escape")
    page.wait_for_timeout(300)
    # 滚动真实滚动容器（<main> 或 window），使「价格明细」头+表体完整居于视口中下部，同时顶部保留「时点摘要」下半段
    page.evaluate("""() => {
      const el = document.querySelector('[data-testid="detail-layout-toggle"]');
      if (!el) return;
      let sc = el.parentElement;
      while (sc && sc !== document.body && sc !== document.documentElement) {
        const st = getComputedStyle(sc);
        if ((st.overflowY === 'auto' || st.overflowY === 'scroll') && sc.scrollHeight > sc.clientHeight + 20) {
          const top = el.getBoundingClientRect().top - sc.getBoundingClientRect().top + sc.scrollTop;
          sc.scrollTop = Math.max(0, top - 280);
          return;
        }
        sc = sc.parentElement;
      }
      el.scrollIntoView({ block: 'center' });
    }""")
    page.wait_for_timeout(600)
    save_shot(page, tmp_dir, "13-detail-tables-and-pointpanel")
    measured["13-detail-tables-and-pointpanel"] = measure_boxes(
        page,
        {
            "detail_layout": '[data-testid="detail-layout-toggle"]',
            "detail_jump": '[data-testid="detail-jump-latest"]',
            "detail_density": '[data-testid="detail-density-toggle"]',
            "detail_export": '[data-testid="export-detail-xlsx"]',
            "detail_fix": '[data-testid="detail-go-fix"]',
            "point_panel": '[data-testid="point-panel"], aside:has-text("时点")',
        },
        SHOT_VP["width"],
        SHOT_VP["height"],
    )
    page.evaluate("""() => {
      document.querySelectorAll('main, .lpl-page, [style*="overflow"]').forEach((el) => {
        if (el.scrollTop > 0) el.scrollTop = 0;
      });
      window.scrollTo(0, 0);
    }""")
    page.locator('button[aria-label="更多显示选项"]').click()
    page.wait_for_timeout(250)
    if page.locator('label:has-text("时点摘要")').first.is_visible():
        page.locator('label:has-text("时点摘要")').first.click()
        page.wait_for_timeout(300)
    page.keyboard.press("Escape")
    page.wait_for_timeout(250)

    # 05: 品牌 · 趋势
    page.locator('[data-testid="chart-display-basis"]').get_by_text("品牌", exact=True).click()
    page.wait_for_timeout(700)
    save_shot(page, tmp_dir, "05-chart-brand-trend")

    # 06: 品牌 · 摆位（开启双币模式展示同字号双币 + 纯白卡片）
    page.locator('[data-testid="chart-tool-row"]').get_by_text("摆位", exact=True).click()
    page.wait_for_timeout(600)
    dc_btn = page.locator('[data-testid="placement-dual-currency-toggle"]').first
    if dc_btn.is_visible():
        dc_btn.click()
        page.wait_for_timeout(550)
    save_shot(page, tmp_dir, "06-chart-brand-placement")

    # 07: 合并视图（开启促销权益展示统一底卡内嵌 Offer）
    page.locator('[data-testid="chart-display-basis"]').get_by_text("合并", exact=True).click()
    page.wait_for_timeout(650)
    page.locator('button[aria-label="更多显示选项"]').click()
    page.wait_for_timeout(250)
    promo_cb = page.locator('label:has-text("促销权益")').first
    if promo_cb.is_visible():
        promo_cb.click()
        page.wait_for_timeout(450)
    page.keyboard.press("Escape")
    page.wait_for_timeout(350)
    save_shot(page, tmp_dir, "07-chart-merged")

    # 切回产品组
    page.locator('[data-testid="chart-display-basis"]').get_by_text("产品组", exact=True).click()
    page.wait_for_timeout(600)

    # 12: 多平台对比
    page.locator('button[aria-label="更多显示选项"]').click()
    page.wait_for_timeout(300)
    mp = page.locator('button:has-text("多平台对比")').first
    if mp.is_visible():
        mp.click()
        page.wait_for_timeout(800)
        save_shot(page, tmp_dir, "12-chart-platform-compare")
        back_btn = page.locator('button:has-text("返回多产品对比")').first
        if back_btn.is_visible():
            back_btn.click()
            page.wait_for_timeout(600)

    # 02: 选品浮窗列表态（含 6 产业、行内改组名、按对标拆组、扁平规格）
    picker_btn = page.locator('[data-testid="product-picker-entry"]').first
    picker_btn.click()
    page.wait_for_selector('#product-picker-dropdown', timeout=10000)
    page.wait_for_timeout(600)
    save_shot(page, tmp_dir, "02-filter-and-picker-list")
    measured["02-filter-and-picker-list"] = measure_boxes(
        page,
        {
            "picker_industry": '#product-picker-dropdown .ant-segmented >> nth=0',
            "picker_group_name": '#product-picker-dropdown [data-testid="group-name"] >> nth=0',
            "picker_config": '#product-picker-dropdown [data-testid="product-group-row"] button >> nth=1',
            "picker_add": '#product-picker-dropdown [data-testid="picker-add-group"]',
            "picker_clear": '#product-picker-dropdown [data-testid="picker-list-clear"]',
            "picker_apply": '#product-picker-dropdown [data-testid="picker-list-apply"]',
        },
        SHOT_VP["width"],
        SHOT_VP["height"],
    )

    # 03: 选品浮窗编辑工作区（二维品牌×档位矩阵 + 悬停对标 + 自动选中对标 + 全选对标）
    page.locator('#product-picker-dropdown [data-testid="product-group-select-trigger"]').first.click()
    page.wait_for_selector('#product-picker-dropdown [data-testid="tier-row"]', timeout=10000)
    page.wait_for_timeout(450)
    # 悬停一条我司机型触发原地 +对标 / ✓对标
    hover_row = page.locator('#product-picker-dropdown [data-testid="tier-row"]').first
    if hover_row.is_visible():
        hover_row.hover()
        page.wait_for_timeout(350)
    save_shot(page, tmp_dir, "03-picker-workspace-benchmark")
    measured["03-picker-workspace-benchmark"] = measure_boxes(
        page,
        {
            "ws_title": '[data-testid="picker-title"]',
            "ws_auto_bench": '[data-testid="ws-auto-bench"]',
            "ws_tier_axis": '[data-testid="tier-axis-col"]',
            "ws_board": '[data-testid="tier-board"]',
            "ws_rec_toggle": '[data-testid="picker-rec-toggle"]',
            "ws_apply": '[data-testid="picker-apply"]',
        },
        SHOT_VP["width"],
        SHOT_VP["height"],
    )
    back_list = page.locator('[data-testid="picker-back"]').first
    if back_list.is_visible():
        back_list.click()
        page.wait_for_timeout(450)

    # 04: 穿戴扁平化末层规格（无二级次级芯片，支持多规格同选）
    wear_tab = page.locator('#product-picker-dropdown').get_by_text("穿戴", exact=True).first
    if wear_tab.is_visible():
        wear_tab.click()
        page.wait_for_timeout(700)
        spec_btn = page.locator('#product-picker-dropdown [data-testid="product-group-row"] button[aria-label^="更换配置"]').first
        if spec_btn.is_visible():
            spec_btn.click()
            page.wait_for_timeout(450)
    save_shot(page, tmp_dir, "04-picker-wearable-flattened")
    page.keyboard.press("Escape")
    page.wait_for_timeout(250)
    page.keyboard.press("Escape")
    page.wait_for_timeout(300)

    # 进入数据管理台
    page.on("dialog", lambda d: d.accept())
    page.locator('[data-testid="header-admin"]').click()
    page.wait_for_selector('[data-testid="admin-nav-rail"]', timeout=20000)
    wait_no_spin(page)

    # 14: 价格明细默认「展示明细（28列）」CRUD（含可改每页条数与清空全表）
    page.locator('[data-testid="admin-nav-price"]').click()
    page.wait_for_selector('[data-testid="price-view-switch"]', timeout=20000)
    wait_no_spin(page)
    page.wait_for_timeout(550)
    save_shot(page, tmp_dir, "14-admin-price-display")
    measured["14-admin-price-display"] = measure_boxes(
        page,
        {
            "admin_rail": '[data-testid="admin-nav-rail"]',
            "price_switch": '[data-testid="price-view-switch"]',
            "open_import": '[data-testid="open-import"]',
            "clear_all": '[data-testid="table-clear-all-btn"]',
            "header_publish": '[data-testid="header-publish-dashboard"]',
        },
        SHOT_VP["width"],
        SHOT_VP["height"],
    )

    # 15: 价格明细 -> Raw 清洗确认（含历史单候选静默、一键最平滑采信与确认写入展示明细）
    page.locator('[data-testid="price-view-switch"]').get_by_text("Raw", exact=False).click()
    page.wait_for_selector('[data-testid="adj-smooth-auto-btn"]', timeout=20000)
    wait_no_spin(page)
    page.wait_for_timeout(700)
    save_shot(page, tmp_dir, "15-admin-price-judge")
    measured["15-admin-price-judge"] = measure_boxes(
        page,
        {
            "adj_queue": '[data-testid="adj-queue-outlier"]',
            "adj_smooth_btn": '[data-testid="adj-smooth-auto-btn"]',
            "raw_commit_btn": '[data-testid="open-commit-raw-modal"]',
            "adj_cand": '[data-testid="adj-cand-0"]',
        },
        SHOT_VP["width"],
        SHOT_VP["height"],
    )

    # 16: 一键最平滑 + 颜色连贯自动采信差异预览弹窗
    page.locator('[data-testid="adj-smooth-auto-btn"]').click()
    page.wait_for_selector('[data-testid="adj-smooth-preview-modal"] table', timeout=20000)
    wait_no_spin(page)
    page.wait_for_timeout(450)
    save_shot(page, tmp_dir, "16-admin-smooth-preview")
    page.keyboard.press("Escape")
    page.wait_for_timeout(350)

    # 17: 对比品牌顺序
    page.locator('[data-testid="admin-nav-brands"]').click()
    page.wait_for_selector('[data-testid="brand-order-page"] .lpl-brand-chip', timeout=15000)
    wait_no_spin(page)
    page.wait_for_timeout(450)
    save_shot(page, tmp_dir, "17-admin-brand-order")
    measured["17-admin-brand-order"] = measure_boxes(
        page,
        {
            "brand_add_rule": '[data-testid="brand-order-add-btn"]',
            "brand_preview": '[data-testid="brand-order-effective-preview"]',
            "brand_chip": '.lpl-brand-chip >> nth=0',
            "brand_add_chip": '[aria-label="添加品牌"] >> nth=0',
            "header_publish": '[data-testid="header-publish-dashboard"]',
        },
        SHOT_VP["width"],
        SHOT_VP["height"],
    )

    # 21: 未保存草稿拦截发布
    chip = page.locator('.lpl-brand-chip').first
    chip.focus()
    page.keyboard.press("ArrowRight")
    page.wait_for_selector('button:has-text("保存")', timeout=8000)
    page.wait_for_timeout(350)
    pub_btn = page.locator('[data-testid="header-publish-dashboard"]').first
    pub_btn.click()
    page.wait_for_selector('.ant-modal-content', timeout=10000)
    page.wait_for_timeout(450)
    save_shot(page, tmp_dir, "21-admin-publish-unsaved-guard")
    page.keyboard.press("Escape")
    page.wait_for_timeout(350)
    disc = page.locator('button:has-text("放弃")').first
    if disc.is_visible():
        disc.click()
        page.wait_for_timeout(450)

    # 20: 正常发布到看板弹窗
    pub_btn.click()
    page.wait_for_selector('.ant-modal-content', timeout=10000)
    page.wait_for_timeout(500)
    save_shot(page, tmp_dir, "20-admin-publish-and-draft")
    page.keyboard.press("Escape")
    page.wait_for_timeout(350)

    # 18: 竞品对标
    page.locator('[data-testid="admin-nav-benchmark"]').click()
    page.wait_for_selector('.lpl-admin-tabpanel .lpl-admin-page', timeout=15000)
    wait_no_spin(page)
    page.wait_for_timeout(550)
    save_shot(page, tmp_dir, "18-admin-benchmark")

    # 19: 产品覆盖
    page.locator('[data-testid="admin-nav-tree"]').click()
    page.wait_for_selector('.lpl-admin-tabpanel .lpl-admin-page', timeout=15000)
    wait_no_spin(page)
    page.wait_for_timeout(550)
    save_shot(page, tmp_dir, "19-admin-product-coverage")

    # 22: 备份恢复确认弹窗（先保存一次对比品牌微调产生新硬链接备份）
    page.locator('[data-testid="admin-nav-brands"]').click()
    page.wait_for_selector('[data-testid="brand-order-page"] .lpl-brand-chip', timeout=15000)
    wait_no_spin(page)
    chip2 = page.locator('.lpl-brand-chip').first
    chip2.focus()
    page.keyboard.press("ArrowRight")
    page.wait_for_selector('button:has-text("保存")', timeout=8000)
    page.locator('button:has-text("保存")').first.click()
    page.wait_for_timeout(1500)
    wait_no_spin(page)
    page.locator('[data-testid="admin-nav-backups"]').click()
    page.wait_for_selector('button:has-text("恢复到此")', timeout=15000)
    wait_no_spin(page)
    page.locator('button:has-text("恢复到此")').first.click()
    page.wait_for_selector('.ant-modal-content', timeout=10000)
    page.wait_for_timeout(450)
    save_shot(page, tmp_dir, "22-admin-backup-restore")

    ctx.close()
    SPOTS_JSON.write_text(json.dumps(measured, ensure_ascii=False, indent=2), encoding="utf-8")
    return measured


def record_demo(
    browser,
    tmp_dir: Path,
    name: str,
    setup_url: str,
    action_fn,
    ready_selector: str = '[data-testid="chart-tool-row"]',
) -> None:
    vid_dir = tmp_dir / f"vid_{name}"
    vid_dir.mkdir(parents=True, exist_ok=True)
    ctx = browser.new_context(viewport=DEMO_VP)
    page = ctx.new_page()
    page.on("dialog", lambda d: d.accept())

    login_and_wait_dashboard(page)
    cookies = ctx.cookies()
    storage_ls = page.evaluate("() => Object.entries(localStorage)")
    ctx.close()

    rec_ctx = browser.new_context(
        viewport=DEMO_VP,
        record_video_dir=str(vid_dir),
        record_video_size=DEMO_VP,
    )
    rec_ctx.add_init_script(CURSOR_INIT_JS)
    rec_ctx.add_cookies(cookies)
    ls_json = json.dumps(storage_ls)
    rec_ctx.add_init_script(
        f"(() => {{ try {{ for (const [k, v] of {ls_json}) localStorage.setItem(k, v); }} catch(e) {{}} }})();"
    )
    t_start = time.monotonic()
    rec_page = rec_ctx.new_page()
    rec_page.on("dialog", lambda d: d.accept())
    rec_page.goto(f"{BASE_URL}{setup_url}", wait_until="domcontentloaded")
    rec_page.wait_for_selector(ready_selector, timeout=25000)
    wait_no_spin(rec_page)
    trim_start = max(0.0, time.monotonic() - t_start - 0.15)
    rec_page.wait_for_timeout(450)

    action_fn(rec_page)
    rec_page.wait_for_timeout(800)

    video = rec_page.video
    rec_ctx.close()
    webm = Path(video.path())
    mp4_out = DEMOS_DIR / f"{name}.mp4"
    poster_out = DEMOS_DIR / f"{name}-poster.webp"
    webm_to_mp4(webm, mp4_out, poster_out, trim_start=trim_start)
    shutil.rmtree(vid_dir, ignore_errors=True)
    sz = mp4_out.stat().st_size / 1024
    print(f"  [demo] {name}.mp4 ({sz:.1f} KB) + poster")


def capture_all_demos(browser, tmp_dir: Path, only_demos: set[str] | None = None) -> None:
    print("\n=== Phase B: Recording 12 Fresh Looping H.264 MP4 Interactive Demos ===")

    def maybe_record(name: str, setup_url: str, action_fn, ready_selector: str = '[data-testid="chart-tool-row"]') -> None:
        if only_demos is not None and not any(name.startswith(k) for k in only_demos):
            return
        record_demo(browser, tmp_dir, name, setup_url, action_fn, ready_selector=ready_selector)

    # M01: 币种 + 同级换国保品 + 6大产业入口
    def demo_m01(p):
        p.wait_for_selector('[data-testid="chart-tool-row"]')
        smooth_click(p, p.locator('.lpl-fb').get_by_text("本币", exact=True).first, 0.3, 0.8)
        smooth_click(p, p.locator('.lpl-fb').get_by_text("USD", exact=True).first, 0.3, 0.7)
        country_sel = p.locator('.lpl-fb .ant-select').first
        smooth_click(p, country_sel, 0.3, 0.5)
        ae_opt = p.locator('.ant-select-item-option:has-text("阿联酋")').first
        if ae_opt.is_visible():
            smooth_click(p, ae_opt, 0.3, 1.0)
        smooth_click(p, p.locator('[data-testid="product-picker-entry"]').first, 0.3, 0.9)

    maybe_record("m01-filter-cascade", "/?c=RU&i=phone&g=week&cur=usd&pt=d&agg=avg", demo_m01)

    # M02: 穿戴扁平末层规格 + 多规格同选
    def demo_m02(p):
        p.wait_for_selector('[data-testid="chart-tool-row"]')
        smooth_click(p, p.locator('[data-testid="product-picker-entry"]').first, 0.3, 0.7)
        spec_btn = p.locator('#product-picker-dropdown [data-testid="product-group-row"] button[aria-label^="更换配置"]').first
        if spec_btn.is_visible():
            smooth_click(p, spec_btn, 0.3, 0.8)
            opt = p.locator('.ant-popover button, .ant-popover label').nth(1)
            if opt.is_visible():
                smooth_click(p, opt, 0.3, 0.7)
            p.keyboard.press("Escape")
            p.wait_for_timeout(500)
        apply_btn = p.locator('#product-picker-dropdown [data-testid="picker-list-apply"]').first
        if apply_btn.is_visible() and apply_btn.is_enabled():
            smooth_click(p, apply_btn, 0.3, 0.9)

    maybe_record("m02-picker-flattened-multispec", "/?c=RU&i=wearable&g=week&cur=usd&pt=d&agg=avg", demo_m02)

    # M03: 二维矩阵选品 + 悬停对标/全选对标 + 组名改名
    def demo_m03(p):
        p.wait_for_selector('[data-testid="chart-tool-row"]')
        smooth_click(p, p.locator('[data-testid="product-picker-entry"]').first, 0.3, 0.65)
        smooth_click(p, p.locator('#product-picker-dropdown [data-testid="product-group-select-trigger"]').first, 0.3, 0.65)
        alt_row = p.locator('#product-picker-dropdown [data-testid="tier-row"]:not([data-selected="true"])').first
        if alt_row.is_visible():
            smooth_click(p, alt_row, 0.3, 0.8)
        rec_btn = p.locator('[data-testid="picker-rec-toggle"]').first
        if rec_btn.is_visible():
            smooth_click(p, rec_btn, 0.3, 0.85)
        ok_grp = p.locator('[data-testid="picker-apply"]').first
        if ok_grp.is_visible() and ok_grp.is_enabled():
            smooth_click(p, ok_grp, 0.3, 0.7)
        apply_btn = p.locator('#product-picker-dropdown [data-testid="picker-list-apply"]').first
        if apply_btn.is_visible() and apply_btn.is_enabled():
            smooth_click(p, apply_btn, 0.3, 0.9)

    maybe_record("m03-picker-2d-matrix-benchmark", "/?c=RU&i=phone&g=week&cur=usd&pt=d&agg=avg", demo_m03)

    # M04: 四形态连切（含摆位纯白卡双币模式）
    def demo_m04(p):
        basis = p.locator('[data-testid="chart-display-basis"]')
        smooth_click(p, basis.get_by_text("品牌", exact=True), 0.3, 0.9)
        smooth_click(p, p.locator('[data-testid="chart-tool-row"]').get_by_text("摆位", exact=True), 0.3, 0.8)
        dc = p.locator('[data-testid="placement-dual-currency-toggle"]').first
        if dc.is_visible():
            smooth_click(p, dc, 0.3, 0.9)
        smooth_click(p, basis.get_by_text("合并", exact=True), 0.3, 0.9)
        smooth_click(p, basis.get_by_text("产品组", exact=True), 0.3, 0.8)

    maybe_record("m04-display-modes", "/?c=RU&i=phone&g=week&cur=usd&pt=d&agg=avg", demo_m04)

    # M05: 默认开启的「缺周沿用」门控（周生效 -> 月禁用 -> 周恢复 -> 仅 RRP 禁用）
    def demo_m05(p):
        carry = p.locator('[data-testid="carry-gap-toggle"]')
        smooth_hover(p, carry, 0.65)
        smooth_click(p, p.locator('.lpl-fb').get_by_text("月", exact=True).first, 0.3, 0.9)
        smooth_hover(p, carry, 0.65)
        smooth_click(p, p.locator('.lpl-fb').get_by_text("周", exact=True).first, 0.3, 0.85)
        smooth_click(p, p.locator('button[aria-label="更多显示选项"]'), 0.25, 0.45)
        smooth_click(p, p.locator('[data-testid="chart-more-menu"] button:has-text("RRP")').first, 0.25, 0.4)
        smooth_click(p, p.locator('[data-testid="chart-more-menu"] button:has-text("折后价")').first, 0.25, 0.7)
        p.keyboard.press("Escape")
        p.wait_for_timeout(450)
        smooth_hover(p, carry, 0.7)

    maybe_record("m05-carry-gap-gating", "/?c=RU&i=phone&g=week&cur=usd&pt=d&agg=avg", demo_m05)

    # M06: 双击时间线固定单周 + 区间量尺底卡内切极差/涨跌 + 时间段分析同步解耦
    def demo_m06(p):
        box = p.locator(".price-trend-split-scroll > div").first.bounding_box()
        if box:
            # 1) 双击固定单周
            dx = box["x"] + box["width"] * 0.56
            dy = box["y"] + box["height"] * 0.42
            p.evaluate("([x, y]) => window.__prdMove && window.__prdMove(x, y)", [dx, dy])
            p.wait_for_timeout(300)
            p.evaluate("([x, y]) => window.__prdPulse && window.__prdPulse(x, y)", [dx, dy])
            p.mouse.dblclick(dx, dy)
            p.wait_for_timeout(1000)
            # 2) 拖拽区间量尺替换单周固定
            x1 = box["x"] + box["width"] * 0.32
            x2 = box["x"] + box["width"] * 0.72
            p.evaluate("([x, y]) => window.__prdMove && window.__prdMove(x, y)", [x1, dy])
            p.wait_for_timeout(250)
            p.mouse.move(x1, dy)
            p.mouse.down()
            for i in range(1, 11):
                nx = x1 + (x2 - x1) * i / 10
                p.mouse.move(nx, dy)
                p.evaluate("([x, y]) => window.__prdMove && window.__prdMove(x, y)", [nx, dy])
                p.wait_for_timeout(30)
            p.mouse.up()
            p.wait_for_timeout(750)
        chg = p.locator('[data-testid="range-summary-card"] button:has-text("区间涨跌")').first
        if chg.is_visible():
            smooth_click(p, chg, 0.3, 0.8)
        rs_btn = p.locator('[data-testid="range-sync-toggle"]').first
        if rs_btn.is_visible():
            smooth_click(p, rs_btn, 0.3, 0.75)
            smooth_click(p, rs_btn, 0.3, 0.85)

    maybe_record("m06-range-ruler-and-doubleclick-pin", "/?c=RU&i=phone&g=week&cur=usd&pt=d&agg=avg", demo_m06)

    # M07: 面板换位 + 下方价格明细默认靠右最新周、分页签 <-> 合并视图与3行加粗Offer
    def demo_m07(p):
        swap_r = p.locator('button[aria-label="向后换位"]:not([disabled]), button[title*="向后换位"]:not([disabled])').first
        if swap_r.is_visible():
            smooth_click(p, swap_r, 0.35, 0.9)
        p.evaluate("""() => {
          const el = document.querySelector('[data-testid="detail-layout-toggle"]');
          if (el) el.scrollIntoView({ behavior: 'smooth', block: 'start' });
        }""")
        p.wait_for_timeout(750)
        layout_btn = p.locator('[data-testid="detail-layout-toggle"]').get_by_text("合并视图", exact=True).first
        if layout_btn.is_visible():
            smooth_click(p, layout_btn, 0.35, 1.0)
        tab_btn = p.locator('[data-testid="detail-layout-toggle"]').get_by_text("分页签", exact=True).first
        if tab_btn.is_visible():
            smooth_click(p, tab_btn, 0.35, 0.9)

    maybe_record("m07-panel-swap-and-detail-merged", "/?c=RU&i=phone&g=week&cur=usd&pt=d&agg=avg", demo_m07)

    # M08: 图例隔离恢复 + 齿轮取消拉齐单图设 Y 限位
    def demo_m08(p):
        smooth_click(p, p.locator('[data-testid="legend-tools-trigger"]'), 0.3, 0.55)
        iso = p.locator('button[aria-label^="隔离 "]').first
        if iso.is_visible():
            smooth_click(p, iso, 0.3, 0.85)
        show_all = p.locator('button:has-text("全部显示")').first
        if show_all.is_visible():
            smooth_click(p, show_all, 0.3, 0.65)
        p.keyboard.press("Escape")
        p.wait_for_timeout(350)
        smooth_click(p, p.locator('button[aria-label="图表显示设置"]'), 0.3, 0.55)
        align_cb = p.locator('label:has-text("分图 Y 轴拉齐")').first
        if align_cb.is_visible():
            smooth_click(p, align_cb, 0.3, 0.7)
        inc_btn = p.locator('button[aria-label*="上限增加"]').first
        if inc_btn.is_visible():
            smooth_click(p, inc_btn, 0.3, 0.65)
        reset_btn = p.locator('button[aria-label="恢复 Y 轴自适应"], button:has-text("自适应")').first
        if reset_btn.is_visible():
            smooth_click(p, reset_btn, 0.3, 0.7)

    maybe_record("m08-legend-isolate-gear-ylimit", "/?c=RU&i=phone&g=week&cur=usd&pt=d&agg=avg", demo_m08)

    # M09: 内嵌促销权益 + 多平台对比 + 纠错模式
    def demo_m09(p):
        smooth_click(p, p.locator('button[aria-label="更多显示选项"]'), 0.3, 0.45)
        promo_cb = p.locator('label:has-text("促销权益")').first
        if promo_cb.is_visible():
            smooth_click(p, promo_cb, 0.3, 0.7)
        mp = p.locator('button:has-text("多平台对比")').first
        if mp.is_visible():
            smooth_click(p, mp, 0.3, 1.0)
            smooth_click(p, p.locator('button:has-text("返回多产品对比")').first, 0.3, 0.85)
        else:
            p.keyboard.press("Escape")
        fab = p.locator('button[aria-label="展开快捷工具"]').first
        if fab.is_visible():
            smooth_click(p, fab, 0.3, 0.5)
            fix_btn = p.locator('button:has-text("纠错模式")').first
            if fix_btn.is_visible():
                smooth_click(p, fix_btn, 0.3, 0.9)

    maybe_record("m09-platform-compare-and-fixmode", "/?c=RU&i=phone&g=week&cur=usd&pt=d&agg=avg", demo_m09)

    # M10: 管理台 展示明细 <-> Raw 清洗确认 + 一键最平滑颜色连贯预览
    def demo_m10(p):
        p.wait_for_selector('[data-testid="price-view-switch"]', timeout=20000)
        wait_no_spin(p)
        p.wait_for_timeout(550)
        smooth_click(p, p.locator('[data-testid="price-view-switch"]').get_by_text("Raw", exact=False), 0.3, 0.9)
        p.wait_for_selector('[data-testid="adj-smooth-auto-btn"]', timeout=20000)
        wait_no_spin(p)
        smooth_click(p, p.locator('[data-testid="adj-smooth-auto-btn"]'), 0.35, 1.2)
        p.wait_for_selector('[data-testid="adj-smooth-preview-modal"] table', timeout=20000)
        p.wait_for_timeout(1200)

    maybe_record(
        "m10-admin-smooth-adjudication",
        "/?p=config&s=price",
        demo_m10,
        ready_selector='[data-testid="price-view-switch"]',
    )

    # M11: 对比品牌顺序芯片调序 + 未保存发布拦截 + 保存后解锁
    def demo_m11(p):
        chip = p.locator('.lpl-brand-chip').first
        smooth_click(p, chip, 0.3, 0.45)
        p.keyboard.press("ArrowRight")
        p.wait_for_selector('button:has-text("保存")', timeout=8000)
        p.wait_for_timeout(650)
        pub_btn = p.locator('[data-testid="header-publish-dashboard"]').first
        smooth_click(p, pub_btn, 0.35, 1.2)
        p.keyboard.press("Escape")
        p.wait_for_timeout(450)
        save_btn = p.locator('button:has-text("保存")').first
        if save_btn.is_visible():
            smooth_click(p, save_btn, 0.35, 1.1)
            wait_no_spin(p)
        smooth_click(p, pub_btn, 0.35, 1.0)

    maybe_record(
        "m11-brand-order-unsaved-guard",
        "/?p=config&s=brands",
        demo_m11,
        ready_selector='[data-testid="brand-order-page"] .lpl-brand-chip',
    )

    # M12: 草稿预检 -> 一键发布到看板
    def demo_m12(p):
        pub_btn = p.locator('[data-testid="header-publish-dashboard"]').first
        smooth_click(p, pub_btn, 0.35, 0.7)
        prev_btn = p.locator('button:has-text("预检待发布看板")').first
        if prev_btn.is_visible():
            smooth_click(p, prev_btn, 0.35, 1.3)
        go_pub = p.locator('[data-testid="draft-preview-publish-btn"]').first
        if go_pub.is_visible():
            smooth_click(p, go_pub, 0.35, 0.8)
            do_pub = p.locator('button:has-text("立即发布到看板")').first
            if do_pub.is_visible() and do_pub.is_enabled():
                smooth_click(p, do_pub, 0.35, 1.3)

    maybe_record(
        "m12-draft-preview-and-publish",
        "/?p=config&s=brands",
        demo_m12,
        ready_selector='[data-testid="brand-order-page"] .lpl-brand-chip',
    )


def main() -> None:
    only_demos: set[str] | None = None
    skip_shots = False
    only_shots = False
    for arg in sys.argv[1:]:
        if arg.startswith("--only-demos="):
            only_demos = {s.strip() for s in arg.split("=", 1)[1].split(",") if s.strip()}
            skip_shots = True
        elif arg == "--only-shots":
            only_shots = True
    if not skip_shots and only_demos is None and not only_shots:
        # 全量重采时先清空旧媒体目录，防止退役截屏/动图残留占预算
        if SHOTS_DIR.exists():
            shutil.rmtree(SHOTS_DIR)
        if DEMOS_DIR.exists():
            shutil.rmtree(DEMOS_DIR)
    SHOTS_DIR.mkdir(parents=True, exist_ok=True)
    DEMOS_DIR.mkdir(parents=True, exist_ok=True)
    tmp_root = Path(tempfile.mkdtemp(prefix="prd-capture-"))
    tmp_data = tmp_root / "data"
    shutil.copytree(REPO_ROOT / "pricelens" / "server" / "data", tmp_data)
    for pidf in ("server.pid", "server-dashboard.pid"):
        (tmp_data / pidf).unlink(missing_ok=True)

    srv_env = {**os.environ, "PRICLENS_DATA_DIR": str(tmp_data)}
    srv_log = (tmp_root / "server.log").open("w", encoding="utf-8")
    proc = subprocess.Popen(
        [
            sys.executable, "-X", "utf8",
            str(REPO_ROOT / "pricelens" / "server" / "server.py"),
            "--port", str(PORT),
        ],
        env=srv_env,
        stdout=srv_log,
        stderr=srv_log,
    )
    try:
        print(f"[capture] Waiting for isolated temp server on {BASE_URL} (data={tmp_data})...")
        wait_for_server()
        print("[capture] Temp server ready.")
        with sync_playwright() as pw:
            browser = pw.chromium.launch(channel="chrome", headless=True)
            try:
                if not skip_shots:
                    capture_static_shots(browser, tmp_root)
                if not only_shots:
                    capture_all_demos(browser, tmp_root, only_demos=only_demos)
            finally:
                browser.close()
    finally:
        proc.terminate()
        try:
            proc.wait(timeout=5)
        except Exception:
            proc.kill()
        srv_log.close()
        shutil.rmtree(tmp_root, ignore_errors=True)
        print("[capture] Cleaned up temp server and sandbox data.")


if __name__ == "__main__":
    main()
