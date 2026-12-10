#!/usr/bin/env python3
"""
PriceAgent 1.0 Web PRD — 全自动实机静图（2× WebP）+ 交互动图（循环 H.264 MP4 + 封面）采集脚本。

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


def wait_for_server(timeout_s: float = 30.0) -> None:
    deadline = time.time() + timeout_s
    while time.time() < deadline:
        try:
            with urllib.request.urlopen(f"{BASE_URL}/api/ping", timeout=2) as resp:
                if resp.status == 200:
                    return
        except Exception:
            time.sleep(0.3)
    raise RuntimeError(f"Temp server on {BASE_URL} failed to start within {timeout_s}s")


def png_to_webp(png_path: Path, webp_path: Path, width: int = 1440, quality: int = 86) -> None:
    webp_path.parent.mkdir(parents=True, exist_ok=True)
    subprocess.run(
        ["cwebp", "-quiet", "-q", str(quality), "-resize", str(width), "0", str(png_path), "-o", str(webp_path)],
        check=True,
    )


def webm_to_mp4(webm_path: Path, mp4_path: Path, poster_path: Path, trim_start: float = 0.0, crf: int = 24) -> None:
    mp4_path.parent.mkdir(parents=True, exist_ok=True)
    ss_args = ["-ss", f"{max(0.0, trim_start):.2f}"] if trim_start > 0.05 else []
    # 压制轻量无音轨循环 MP4（裁剪 Playwright 顶部 chrome 映射到低部的 86px 灰条），若超 560KB 自动提 CRF 重压
    for try_crf in (crf, crf + 3, crf + 6):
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
        if mp4_path.stat().st_size <= 560 * 1024:
            break
    # 提取封面帧 WebP
    tmp_png = webm_path.with_suffix(".poster.png")
    subprocess.run(
        ["ffmpeg", "-y", "-loglevel", "error", "-ss", "0.2", "-i", str(mp4_path), "-vframes", "1", str(tmp_png)],
        check=True,
    )
    png_to_webp(tmp_png, poster_path, width=1280, quality=84)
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


def wait_no_spin(page, timeout_ms: int = 15000) -> None:
    try:
        page.locator(".ant-spin-spinning").first.wait_for(state="hidden", timeout=timeout_ms)
    except Exception:
        pass
    page.wait_for_timeout(350)


def save_shot(page, tmp_dir: Path, name: str, clip=None, full_page: bool = False) -> None:
    png = tmp_dir / f"{name}.png"
    page.screenshot(path=str(png), clip=clip, full_page=full_page)
    png_to_webp(png, SHOTS_DIR / f"{name}.webp", width=1440, quality=86)
    png.unlink(missing_ok=True)
    sz = (SHOTS_DIR / f"{name}.webp").stat().st_size / 1024
    print(f"  [shot] {name}.webp ({sz:.1f} KB)")
    if sz < 8.0:
        raise RuntimeError(f"Captured screenshot {name}.webp looks blank/spinner ({sz:.1f} KB)")


def create_sample_raw_csv(tmp_dir: Path) -> Path:
    """生成轻量仿真原始全量表 CSV（6 行：覆盖标准行、规格拆分、重复键去重、未知品牌/新品核对、异常值）。"""
    csv_path = tmp_dir / "sample_raw_weekly.csv"
    lines = [
        "week,date,country,industry,brand,model,color_size,platform,shop,rrp,discounted_price,currency,url,offer",
        '2026W48,2026-11-25,RU,Phone,HUAWEI,Mate X6,"12+512GB / Black",DNS,DNS,169990,159990,RUB,https://example.com/matex6-a,"直降10000"',
        '2026W48,2026-11-25,RU,Phone,HUAWEI,Mate X6,"12+512GB / Black",DNS,DNS,169990,154990,RUB,https://example.com/matex6-b,"会员立减"',
        '2026W48,2026-11-25,RU,Tablet,Apple,iPad Air M4,"11""/WiFi/8+256 GB",DNS,DNS,89990,82990,RUB,https://example.com/ipad-11,"12期免息"',
        '2026W48,2026-11-25,RU,Tablet,Apple,iPad Air M4,"13""/WiFi/12+256 GB",DNS,DNS,109990,99990,RUB,https://example.com/ipad-13,"赠保护壳"',
        '2026W48,2026-11-25,RU,Phone,HUAWEI,Mate 80 Ultra Demo,"16+512GB / Obsidian",DNS,DNS,149990,139990,RUB,https://example.com/mate80-demo,"新品首发"',
        '2026W48,2026-11-25,RU,Phone,Honor,Magic V5,"16+512GB / Velvet",DNS,DNS,179990,164990,RUB,https://example.com/magicv5,"赠耳机"',
    ]
    csv_path.write_text("\n".join(lines), encoding="utf-8-sig")
    return csv_path


def capture_static_shots(browser, tmp_dir: Path, sample_csv: Path) -> dict:
    print("\n=== Phase A: Capturing 2× Static WebP Screenshots & Measuring Hotspot Coordinates ===")
    measured = {}
    ctx = browser.new_context(viewport=SHOT_VP, device_scale_factor=2)
    page = ctx.new_page()
    login_and_wait_dashboard(page)

    # 01: 主看板总览（产品组分图）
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

    # 11: 区间量尺 + 区间涨跌卡
    page.locator('[data-testid="carry-gap-toggle"]').click()
    page.wait_for_timeout(350)
    # 拖拽刷选第一张图表画布
    svg = page.locator("canvas, svg").first
    box = page.locator(".price-trend-split-scroll > div").first.bounding_box()
    if box:
        x1 = box["x"] + box["width"] * 0.34
        x2 = box["x"] + box["width"] * 0.72
        y = box["y"] + box["height"] * 0.48
        page.mouse.move(x1, y)
        page.mouse.down()
        page.mouse.move(x2, y, steps=12)
        page.mouse.up()
        page.wait_for_timeout(550)
        chg_btn = page.locator('button:has-text("区间涨跌")').first
        if chg_btn.is_visible():
            chg_btn.click()
            page.wait_for_timeout(450)
    save_shot(page, tmp_dir, "11-chart-range-ruler")
    # 清除选区
    clr = page.locator('button[aria-label="清除时间段选择"]').first
    if clr.is_visible():
        clr.click()
        page.wait_for_timeout(300)

    # 13: 价差与明细 + 时点摘要
    page.locator('button[aria-label="更多显示选项"]').click()
    page.wait_for_timeout(300)
    pp_cb = page.locator('label:has-text("时点摘要")').first
    if pp_cb.is_visible():
        pp_cb.click()
        page.wait_for_timeout(450)
    page.keyboard.press("Escape")
    page.wait_for_timeout(300)
    page.evaluate("window.scrollTo(0, 520)")
    page.wait_for_timeout(450)
    save_shot(page, tmp_dir, "13-detail-tables-and-pointpanel")
    measured["13-detail-tables-and-pointpanel"] = measure_boxes(
        page,
        {
            "detail_tabs": '[role="tablist"] >> nth=0',
            "detail_density": 'button:has-text("精简"), .ant-segmented:has-text("精简")',
            "detail_export": 'button:has-text("导出")',
            "point_panel": '[data-testid="point-panel"], :text("时点摘要")',
        },
        SHOT_VP["width"],
        SHOT_VP["height"],
    )
    page.evaluate("window.scrollTo(0, 0)")
    # 关闭时点摘要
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

    # 06: 品牌 · 摆位
    page.locator('[data-testid="chart-tool-row"]').get_by_text("摆位", exact=True).click()
    page.wait_for_timeout(700)
    save_shot(page, tmp_dir, "06-chart-brand-placement")

    # 07: 合并视图
    page.locator('[data-testid="chart-display-basis"]').get_by_text("合并", exact=True).click()
    page.wait_for_timeout(700)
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

    # 02: 选品浮窗列表态
    picker_btn = page.locator('[data-testid="product-picker-entry"]').first
    picker_btn.click()
    page.wait_for_selector('#product-picker-dropdown', timeout=10000)
    page.wait_for_timeout(600)
    save_shot(page, tmp_dir, "02-filter-and-picker-list")
    measured["02-filter-and-picker-list"] = measure_boxes(
        page,
        {
            "picker_industry": '#product-picker-dropdown .ant-segmented >> nth=0',
            "picker_clear": '#product-picker-dropdown button:has-text("清空")',
            "picker_add": '#product-picker-dropdown button:has-text("添加产品组")',
            "picker_config": '#product-picker-dropdown [data-testid="product-group-row"] button >> nth=1',
            "picker_price": '#product-picker-dropdown [data-testid="product-group-price"]',
            "picker_apply": '#product-picker-dropdown button:has-text("应用")',
        },
        SHOT_VP["width"],
        SHOT_VP["height"],
    )

    # 03: 选品浮窗编辑态（点击第一个产品组进入按档位，再点选另一款华为机型触发自动对标竞品浮窗）
    page.locator('#product-picker-dropdown [data-testid="product-group-select-trigger"]').first.click()
    page.wait_for_selector('#product-picker-dropdown [data-testid="tier-row"]', timeout=10000)
    page.wait_for_timeout(450)
    alt_huawei = page.locator('#product-picker-dropdown [data-col="0"] [data-testid="tier-row"]:not([data-selected="true"])').first
    if alt_huawei.is_visible():
        alt_huawei.click()
        page.wait_for_timeout(700)
    save_shot(page, tmp_dir, "03-picker-workspace-benchmark")
    measured["03-picker-workspace-benchmark"] = measure_boxes(
        page,
        {
            "ws_title": '[data-testid="picker-title"]',
            "ws_main_col": '#product-picker-dropdown [data-testid="tier-col-head"] >> nth=0',
            "ws_comp_col": '#product-picker-dropdown [data-testid="tier-col-head"] >> nth=1',
            "ws_rec_toggle": '[data-testid="picker-rec-toggle"]',
            "ws_clear": '[data-testid="picker-clear"]',
            "ws_apply": '[data-testid="picker-apply"]',
        },
        SHOT_VP["width"],
        SHOT_VP["height"],
    )
    back_list = page.locator('#product-picker-dropdown button:has-text("返回"), #product-picker-dropdown button[aria-label*="返回"]').first
    if back_list.is_visible():
        back_list.click()
        page.wait_for_timeout(450)

    # 04: 穿戴次级配置（材质/网络制式）
    wear_tab = page.locator('#product-picker-dropdown').get_by_text("穿戴", exact=True).first
    if wear_tab.is_visible():
        wear_tab.click()
        page.wait_for_timeout(750)
        color_btn = page.locator('#product-picker-dropdown [data-testid="product-group-row"] button:has-text("蓝牙"), #product-picker-dropdown [data-testid="product-group-row"] button:has-text("aluminium"), #product-picker-dropdown [data-testid="product-group-row"] button:has-text("次级")').first
        if color_btn.is_visible():
            color_btn.click()
            page.wait_for_timeout(500)
    save_shot(page, tmp_dir, "04-picker-wearable-secondary")
    page.keyboard.press("Escape")
    page.wait_for_timeout(250)
    page.keyboard.press("Escape")
    page.wait_for_timeout(300)

    # 通过页头按钮进入数据管理台（SPA 内切换，自动切到 draft 包并稳定等待加载完成）
    page.on("dialog", lambda d: d.accept())
    page.locator('[data-testid="header-admin"]').click()
    page.wait_for_selector('[data-testid="admin-nav-rail"]', timeout=20000)
    wait_no_spin(page)

    # 14: 原始全量表智能清洗（上传样例 CSV 并等待对照区完成渲染）
    page.locator('[data-testid="admin-nav-cleaner"]').click()
    page.wait_for_selector('.ant-upload-drag', timeout=15000)
    page.wait_for_selector('input[type="file"]', state="attached", timeout=15000)
    wait_no_spin(page)
    file_input = page.locator('input[type="file"]').first
    file_input.set_input_files(str(sample_csv))
    page.wait_for_selector('[data-testid="cleaner-wb-compare"]', timeout=20000)
    wait_no_spin(page)
    page.wait_for_timeout(500)
    save_shot(page, tmp_dir, "14-admin-cleaner")
    measured["14-admin-cleaner"] = measure_boxes(
        page,
        {
            "admin_rail": '[data-testid="admin-nav-rail"]',
            "cleaner_mode": '.lpl-admin-tabpanel .ant-segmented >> nth=0',
            "cleaner_mapping": '[data-testid="cleaner-wb-mapping-toggle"]',
            "cleaner_compare": '[data-testid="cleaner-wb-compare"]',
            "cleaner_apply": 'button:has-text("写入价格主表")',
            "header_publish": '[data-testid="header-publish-dashboard"]',
        },
        SHOT_VP["width"],
        SHOT_VP["height"],
    )

    # 15: 价格明细 -> 裁决
    page.locator('[data-testid="admin-nav-price"]').click()
    page.wait_for_selector('.lpl-admin-tabpanel .lpl-admin-page', timeout=15000)
    wait_no_spin(page)
    page.wait_for_timeout(600)
    save_shot(page, tmp_dir, "15-admin-price-judge")

    # 16: 价格明细 -> 表格
    tbl_btn = page.locator('.lpl-admin-tabpanel').get_by_text("表格", exact=True).first
    if tbl_btn.is_visible():
        tbl_btn.click()
        page.wait_for_selector('.lpl-admin-tabpanel .ant-table-row', timeout=15000)
        wait_no_spin(page)
        page.wait_for_timeout(450)
    save_shot(page, tmp_dir, "16-admin-price-table")

    # 17: 对比品牌顺序（注意真实 section key 为 brands！）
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

    # 21: 发布到看板未保存拦截（在对比品牌顺序键盘右移芯片但不保存，直接点右上角发布到看板）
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

    # 22: 备份恢复弹窗（先在对比品牌顺序保存一次小改动确保沙盒里一定有最新备份，再打开备份恢复确认弹窗）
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

    # 先静默登录，捕获干净 Cookie & localStorage
    login_and_wait_dashboard(page)
    cookies = ctx.cookies()
    storage_ls = page.evaluate("() => Object.entries(localStorage)")
    ctx.close()

    # 正式干净录制 Context（从 0.0s 起就是已登录态，等 ready_selector 就绪后执行动作）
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
    rec_page.wait_for_timeout(500)

    action_fn(rec_page)
    rec_page.wait_for_timeout(850)

    video = rec_page.video
    rec_ctx.close()
    webm = Path(video.path())
    mp4_out = DEMOS_DIR / f"{name}.mp4"
    poster_out = DEMOS_DIR / f"{name}-poster.webp"
    webm_to_mp4(webm, mp4_out, poster_out, trim_start=trim_start)
    shutil.rmtree(vid_dir, ignore_errors=True)
    sz = mp4_out.stat().st_size / 1024
    print(f"  [demo] {name}.mp4 ({sz:.1f} KB) + poster")


def capture_all_demos(browser, tmp_dir: Path, sample_csv: Path, only_demos: set[str] | None = None) -> None:
    print("\n=== Phase B: Recording 12 Looping H.264 MP4 Interactive Demos ===")

    def maybe_record(name: str, setup_url: str, action_fn, ready_selector: str = '[data-testid="chart-tool-row"]') -> None:
        if only_demos is not None and not any(name.startswith(k) for k in only_demos):
            return
        record_demo(browser, tmp_dir, name, setup_url, action_fn, ready_selector=ready_selector)

    # M01: 筛选条级联（切国家平台自动跟随 + 切币种 + 切产业）
    def demo_m01(p):
        p.wait_for_selector('[data-testid="chart-tool-row"]')
        # 切换币种 USD -> 本币 -> USD
        smooth_click(p, p.locator('.lpl-fb').get_by_text("本币", exact=True).first, 0.35, 0.9)
        smooth_click(p, p.locator('.lpl-fb').get_by_text("USD", exact=True).first, 0.35, 0.8)
        # 切换国家 RU -> 阿联酋
        country_sel = p.locator('.lpl-fb .ant-select').first
        smooth_click(p, country_sel, 0.35, 0.5)
        ae_opt = p.locator('.ant-select-item-option:has-text("阿联酋")').first
        if ae_opt.is_visible():
            smooth_click(p, ae_opt, 0.3, 1.2)

    maybe_record("m01-filter-cascade", "/?c=RU&i=phone&g=week&cur=usd&pt=d&agg=avg", demo_m01)

    # M02: 穿戴次级配置实时变价 & URL gcfg 编码
    def demo_m02(p):
        p.wait_for_selector('[data-testid="chart-tool-row"]')
        trigger = p.locator('[data-testid="product-picker-entry"]').first
        smooth_click(p, trigger, 0.35, 0.8)
        color_btn = p.locator('#product-picker-dropdown [data-testid="product-group-row"] button:has-text("蓝牙"), #product-picker-dropdown [data-testid="product-group-row"] button:has-text("aluminium")').first
        if color_btn.is_visible():
            smooth_click(p, color_btn, 0.35, 0.7)
            ti_cb = p.locator('label:has-text("titanium")').first
            al_cb = p.locator('label:has-text("aluminium")').first
            if ti_cb.is_visible():
                smooth_click(p, ti_cb, 0.3, 0.5)
            if al_cb.is_visible():
                smooth_click(p, al_cb, 0.3, 0.8)
            p.keyboard.press("Escape")
            p.wait_for_timeout(700)
        apply_btn = p.locator('#product-picker-dropdown button:has-text("应用")').first
        if apply_btn.is_visible():
            smooth_click(p, apply_btn, 0.35, 1.0)

    maybe_record("m02-picker-secondary-price", "/?c=RU&i=wearable&g=week&cur=usd&pt=d&agg=avg", demo_m02)

    # M03: 选品编辑组切换主品 -> 自动弹出对标竞品浮窗 -> 一键加入 -> 应用
    def demo_m03(p):
        p.wait_for_selector('[data-testid="chart-tool-row"]')
        trigger = p.locator('[data-testid="product-picker-entry"]').first
        smooth_click(p, trigger, 0.35, 0.7)
        edit_grp = p.locator('#product-picker-dropdown [data-testid="product-group-select-trigger"]').first
        smooth_click(p, edit_grp, 0.3, 0.65)
        alt_row = p.locator('#product-picker-dropdown [data-col="0"] [data-testid="tier-row"]:not([data-selected="true"])').first
        if alt_row.is_visible():
            smooth_click(p, alt_row, 0.35, 1.0)
        rec_btn = p.locator('[data-testid="picker-rec-toggle"]').first
        if rec_btn.is_visible():
            smooth_click(p, rec_btn, 0.35, 0.85)
        ok_grp = p.locator('[data-testid="picker-apply"]').first
        if ok_grp.is_visible() and ok_grp.is_enabled():
            smooth_click(p, ok_grp, 0.3, 0.7)
        apply_btn = p.locator('#product-picker-dropdown button:has-text("应用")').last
        if apply_btn.is_visible():
            smooth_click(p, apply_btn, 0.35, 0.9)

    maybe_record("m03-picker-benchmark-flyout", "/?c=RU&i=phone&g=week&cur=usd&pt=d&agg=avg", demo_m03)

    # M04: 显示模式四连切（产品组 -> 品牌·趋势 -> 品牌·摆位 -> 合并 -> 产品组）
    def demo_m04(p):
        p.wait_for_selector('[data-testid="chart-display-basis"]')
        basis = p.locator('[data-testid="chart-display-basis"]')
        smooth_click(p, basis.get_by_text("品牌", exact=True), 0.35, 1.0)
        smooth_click(p, p.locator('[data-testid="chart-tool-row"]').get_by_text("摆位", exact=True), 0.35, 1.0)
        smooth_click(p, basis.get_by_text("合并", exact=True), 0.35, 1.0)
        smooth_click(p, basis.get_by_text("产品组", exact=True), 0.35, 0.9)

    maybe_record("m04-display-modes", "/?c=RU&i=phone&g=week&cur=usd&pt=d&agg=avg", demo_m04)

    # M05: 缺周沿用开关 + 月粒度禁用 + 仅 RRP 禁用
    def demo_m05(p):
        p.wait_for_selector('[data-testid="carry-gap-toggle"]')
        carry = p.locator('[data-testid="carry-gap-toggle"]')
        smooth_click(p, carry, 0.35, 0.9)
        smooth_click(p, p.locator('.lpl-fb').get_by_text("月", exact=True).first, 0.35, 1.0)
        smooth_hover(p, carry, 0.7)
        smooth_click(p, p.locator('.lpl-fb').get_by_text("周", exact=True).first, 0.35, 0.9)
        # 切换为仅 RRP
        smooth_click(p, p.locator('button[aria-label="更多显示选项"]'), 0.3, 0.5)
        smooth_click(p, p.locator('[data-testid="chart-more-menu"] button:has-text("RRP")').first, 0.25, 0.4)
        smooth_click(p, p.locator('[data-testid="chart-more-menu"] button:has-text("折后价")').first, 0.25, 0.8)
        p.keyboard.press("Escape")
        p.wait_for_timeout(600)
        smooth_hover(p, carry, 0.7)

    maybe_record("m05-carry-gap-gating", "/?c=RU&i=phone&g=week&cur=usd&pt=d&agg=avg", demo_m05)

    # M06: 区间刷选量尺（极差 <-> 涨跌）+ 轴同步 OFF -> ON 保留框选
    def demo_m06(p):
        p.wait_for_selector(".price-trend-split-scroll > div")
        box = p.locator(".price-trend-split-scroll > div").first.bounding_box()
        if box:
            x1 = box["x"] + box["width"] * 0.32
            x2 = box["x"] + box["width"] * 0.72
            y = box["y"] + box["height"] * 0.48
            p.evaluate("([x, y]) => window.__prdMove && window.__prdMove(x, y)", [x1, y])
            p.wait_for_timeout(300)
            p.mouse.move(x1, y)
            p.mouse.down()
            for i in range(1, 13):
                nx = x1 + (x2 - x1) * i / 12
                p.mouse.move(nx, y)
                p.evaluate("([x, y]) => window.__prdMove && window.__prdMove(x, y)", [nx, y])
                p.wait_for_timeout(35)
            p.mouse.up()
            p.wait_for_timeout(800)
        chg = p.locator('button:has-text("区间涨跌")').first
        if chg.is_visible():
            smooth_click(p, chg, 0.35, 0.9)
        sync_btn = p.locator('button[aria-label="轴同步"]').first
        smooth_click(p, sync_btn, 0.35, 0.8)
        smooth_click(p, sync_btn, 0.35, 1.0)

    maybe_record("m06-range-ruler-axis-sync", "/?c=RU&i=phone&g=week&cur=usd&pt=d&agg=avg", demo_m06)

    # M07: 面板换位全链路同步（图表 + 下方价差明细页签 + URL）
    def demo_m07(p):
        p.wait_for_selector('[data-testid="chart-tool-row"]')
        p.evaluate("window.scrollTo(0, 120)")
        p.wait_for_timeout(400)
        swap_r = p.locator('button[aria-label="向后换位"]:not([disabled]), button[title*="向后换位"]:not([disabled])').first
        smooth_click(p, swap_r, 0.4, 1.1)
        swap_l = p.locator('button[aria-label="向前换位"]:not([disabled]), button[title*="向前换位"]:not([disabled])').first
        if swap_l.is_visible():
            smooth_click(p, swap_l, 0.4, 1.0)

    # M08: 图例隔离恢复 + 齿轮取消拉齐单图设 Y 限位
    def demo_m08(p):
        p.wait_for_selector('[data-testid="legend-tools-trigger"]')
        smooth_click(p, p.locator('[data-testid="legend-tools-trigger"]'), 0.3, 0.6)
        iso = p.locator('button[aria-label^="隔离 "]').first
        if iso.is_visible():
            smooth_click(p, iso, 0.35, 0.9)
        show_all = p.locator('button:has-text("全部显示")').first
        if show_all.is_visible():
            smooth_click(p, show_all, 0.35, 0.7)
        p.keyboard.press("Escape")
        p.wait_for_timeout(400)
        smooth_click(p, p.locator('button[aria-label="图表显示设置"]'), 0.3, 0.6)
        align_cb = p.locator('label:has-text("分图 Y 轴拉齐")').first
        if align_cb.is_visible():
            smooth_click(p, align_cb, 0.35, 0.8)
        inc_btn = p.locator('button[aria-label*="上限增加"]').first
        if inc_btn.is_visible():
            smooth_click(p, inc_btn, 0.3, 0.7)
        reset_btn = p.locator('button[aria-label="恢复 Y 轴自适应"], button:has-text("自适应")').first
        if reset_btn.is_visible():
            smooth_click(p, reset_btn, 0.3, 0.8)

    # M09: 多平台对比 + 纠错模式
    def demo_m09(p):
        p.wait_for_selector('button[aria-label="更多显示选项"]')
        smooth_click(p, p.locator('button[aria-label="更多显示选项"]'), 0.3, 0.5)
        smooth_click(p, p.locator('button:has-text("多平台对比")').first, 0.35, 1.1)
        smooth_click(p, p.locator('button:has-text("返回多产品对比")').first, 0.35, 0.9)
        fab = p.locator('button[aria-label="展开快捷工具"]').first
        if fab.is_visible():
            smooth_click(p, fab, 0.3, 0.55)
            fix_btn = p.locator('button:has-text("纠错模式")').first
            if fix_btn.is_visible():
                smooth_click(p, fix_btn, 0.3, 0.95)

    maybe_record("m07-panel-swap-sync", "/?c=RU&i=phone&g=week&cur=usd&pt=d&agg=avg", demo_m07)
    maybe_record("m08-legend-isolate-gear-ylimit", "/?c=RU&i=phone&g=week&cur=usd&pt=d&agg=avg", demo_m08)
    maybe_record("m09-platform-compare-and-fixmode", "/?c=RU&i=phone&g=week&cur=usd&pt=d&agg=avg", demo_m09)

    # M10: 全量表清洗工作台（上传 -> 对比 -> 跳过行 -> 实体核对）
    def demo_m10(p):
        p.wait_for_selector('input[type="file"]', state="attached", timeout=15000)
        file_input = p.locator('input[type="file"]').first
        file_input.set_input_files(str(sample_csv))
        p.wait_for_selector('[data-testid="cleaner-wb-compare"]', timeout=20000)
        wait_no_spin(p)
        p.wait_for_timeout(700)
        skip_btn = p.locator('[data-testid="cleaner-wb-compare"] button:has-text("跳过")').first
        if skip_btn.is_visible():
            smooth_click(p, skip_btn, 0.35, 1.0)
        p.evaluate("window.scrollTo(0, 260)")
        p.wait_for_timeout(850)

    maybe_record(
        "m10-raw-cleaner-workbench",
        "/?p=config&s=cleaner",
        demo_m10,
        ready_selector='.ant-upload-drag',
    )

    # M11: 对比品牌顺序芯片键盘调序 + 未保存直接点发布拦截 + 保存后解锁
    def demo_m11(p):
        chip = p.locator('.lpl-brand-chip').first
        smooth_click(p, chip, 0.3, 0.45)
        p.keyboard.press("ArrowRight")
        p.wait_for_selector('button:has-text("保存")', timeout=8000)
        p.wait_for_timeout(700)
        pub_btn = p.locator('[data-testid="header-publish-dashboard"]').first
        smooth_click(p, pub_btn, 0.35, 1.3)
        p.keyboard.press("Escape")
        p.wait_for_timeout(500)
        save_btn = p.locator('button:has-text("保存")').first
        if save_btn.is_visible():
            smooth_click(p, save_btn, 0.35, 1.2)
            wait_no_spin(p)
        smooth_click(p, pub_btn, 0.35, 1.1)

    maybe_record(
        "m11-brand-order-unsaved-guard",
        "/?p=config&s=brands",
        demo_m11,
        ready_selector='[data-testid="brand-order-page"] .lpl-brand-chip',
    )

    # M12: 草稿预检 -> 一键发布到看板
    def demo_m12(p):
        pub_btn = p.locator('[data-testid="header-publish-dashboard"]').first
        smooth_click(p, pub_btn, 0.35, 0.75)
        prev_btn = p.locator('button:has-text("预检待发布看板")').first
        if prev_btn.is_visible():
            smooth_click(p, prev_btn, 0.35, 1.4)
        go_pub = p.locator('[data-testid="draft-preview-publish-btn"]').first
        if go_pub.is_visible():
            smooth_click(p, go_pub, 0.35, 0.85)
            do_pub = p.locator('button:has-text("立即发布到看板")').first
            if do_pub.is_visible() and do_pub.is_enabled():
                smooth_click(p, do_pub, 0.35, 1.5)

    maybe_record(
        "m12-draft-preview-and-publish",
        "/?p=config&s=brands",
        demo_m12,
        ready_selector='[data-testid="brand-order-page"] .lpl-brand-chip',
    )


def main() -> None:
    only_demos: set[str] | None = None
    skip_shots = False
    for arg in sys.argv[1:]:
        if arg.startswith("--only-demos="):
            only_demos = {s.strip() for s in arg.split("=", 1)[1].split(",") if s.strip()}
            skip_shots = True
    SHOTS_DIR.mkdir(parents=True, exist_ok=True)
    DEMOS_DIR.mkdir(parents=True, exist_ok=True)
    tmp_root = Path(tempfile.mkdtemp(prefix="prd-capture-"))
    tmp_data = tmp_root / "data"
    shutil.copytree(REPO_ROOT / "pricelens" / "server" / "data", tmp_data)
    for pidf in ("server.pid", "server-dashboard.pid"):
        (tmp_data / pidf).unlink(missing_ok=True)
    sample_csv = create_sample_raw_csv(tmp_root)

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
                    capture_static_shots(browser, tmp_root, sample_csv)
                capture_all_demos(browser, tmp_root, sample_csv, only_demos=only_demos)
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
