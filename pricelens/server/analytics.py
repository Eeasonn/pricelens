# ============================================================
# 访问与操作统计（纯 Python 标准库，线程安全 JSONL 持久化）。
# - 落盘路径：<data_dir>/analytics-events.jsonl
# - 事件类型：login_ok / login_fail / logout / pageview / export / write / import
# - 超过 50,000 行时自动裁剪，保留最新 40,000 行（原子替换）。
# - summary(days, users_map) 输出与前端 AnalyticsSummary 精确对齐。
# - Analytics(data_dir, now=…)：时钟可注入（2026-12-04 审计 F-57），「今天」不再依赖真实时钟。
# - 客户端上报的 page / section / country 只认名录里的值（sanitize_event，F-45）；CSV 导出对
#   以 = + - @ 开头的文本加前导 '（F-46）。
# ============================================================
import csv
import io
import json
import os
import threading
from collections import Counter
from datetime import datetime, timedelta

EVENT_TYPES = ('login_ok', 'login_fail', 'logout', 'pageview', 'export', 'write', 'import')
MAX_LINES = 50_000
KEEP_LINES = 40_000

PAGE_LABELS = {
    'overview': '国家总览',
    'dashboard': '价格走势',
    'config': '数据管理',
    'config:tree': '产品覆盖',
    'config:benchmark': '竞品对标',
    'config:promo': '大促档期',
    'config:brands': '对比品牌顺序',
    'config:price': '价格明细',
    'config:master': '国家与基础表',
    'config:backups': '备份恢复',
    'config:users': '账号与权限',
    'config:analytics': '访问运营',
}
# 客户端能上报的页面键（与前端 App.tsx 的 page、Config.tsx 的 ADMIN_SECTIONS 一致）
PAGE_KEYS = tuple(k for k in PAGE_LABELS if ':' not in k)
CONFIG_SECTIONS = tuple(k.split(':', 1)[1] for k in PAGE_LABELS if k.startswith('config:'))
# Excel 会当公式求值的前导字符
FORMULA_PREFIXES = ('=', '+', '-', '@')


def _now_iso(now=None):
    return (now or datetime.now()).strftime('%Y-%m-%d %H:%M:%S')


def _clean_str(val, max_len=200):
    if val is None:
        return ''
    s = str(val).replace('\r', ' ').replace('\n', ' ').strip()
    return s[:max_len]


def excel_safe(text):
    """CSV 单元格防公式注入（审计 F-46）：以 = + - @ \\t \\r 开头的文本加一个前导 '，Excel 当文本显示、不求值；
    其它值原样。只用于文本列——数值列（如 -0.1 的折扣率）不能加。"""
    s = str(text if text is not None else '')
    return f"'{s}" if s.startswith(FORMULA_PREFIXES) or s.startswith(('\t', '\r')) else s


def sanitize_event(page, section, country, countries):
    """客户端上报的维度只认名录（审计 F-45：以前任意登录用户都能往「按国家访问分布」「最近记录」里
    写任意文本）。page ∈ PAGE_KEYS；section 只在 page 是管理台（config）时保留，且必须是其下的已知页签；
    country 必须是国家编码名录成员（区分大小写）。不认识的值丢弃成空串。"""
    page = _clean_str(page, 64)
    section = _clean_str(section, 64)
    country = _clean_str(country, 32)
    return {
        'page': page if page in PAGE_KEYS else '',
        'section': section if page == 'config' and section in CONFIG_SECTIONS else '',
        'country': country if country in (countries or ()) else '',
    }


def _page_key(ev):
    page = ev.get('page') or ''
    section = ev.get('section') or ''
    if page == 'config' and section:
        return f'{page}:{section}'
    return page


class Analytics:
    def __init__(self, data_dir, now=None):
        """now: 返回 datetime 的可调用对象；不传用真实时钟。"""
        os.makedirs(data_dir, exist_ok=True)
        self.path = os.path.join(data_dir, 'analytics-events.jsonl')
        self.lock = threading.Lock()
        self.now = now or datetime.now
        self._line_count = self._count_lines()

    def _count_lines(self):
        if not os.path.exists(self.path):
            return 0
        try:
            with open(self.path, 'rb') as f:
                return sum(1 for _ in f)
        except OSError:
            return 0

    def record(self, ev):
        if not isinstance(ev, dict):
            return None
        ev_type = _clean_str(ev.get('type'), 32)
        if ev_type not in EVENT_TYPES:
            raise ValueError(f'未知事件类型：{ev_type}')
        row = {
            'ts': _clean_str(ev.get('ts'), 32) or _now_iso(self.now()),
            'type': ev_type,
            'user': _clean_str(ev.get('user'), 64),
            'role': _clean_str(ev.get('role'), 32),
            'ip': _clean_str(ev.get('ip'), 64),
            'page': _clean_str(ev.get('page'), 64),
            'section': _clean_str(ev.get('section'), 64),
            'country': _clean_str(ev.get('country'), 32),
            'industry': _clean_str(ev.get('industry'), 32),
            'detail': _clean_str(ev.get('detail'), 500),
            'ua': _clean_str(ev.get('ua'), 200),
        }
        line = json.dumps(row, ensure_ascii=False) + '\n'
        with self.lock:
            os.makedirs(os.path.dirname(self.path), exist_ok=True)
            with open(self.path, 'a', encoding='utf-8') as f:
                f.write(line)
            self._line_count += 1
            if self._line_count > MAX_LINES:
                self._trim_locked()
        return row

    def _trim_locked(self):
        try:
            with open(self.path, 'r', encoding='utf-8') as f:
                lines = f.readlines()
        except OSError:
            return
        if len(lines) <= MAX_LINES:
            self._line_count = len(lines)
            return
        kept = lines[-KEEP_LINES:]
        tmp = self.path + '.tmp'
        try:
            with open(tmp, 'w', encoding='utf-8') as f:
                f.writelines(kept)
            os.replace(tmp, self.path)
        except BaseException:
            try:
                if os.path.exists(tmp):
                    os.unlink(tmp)
            except OSError:
                pass
            raise
        self._line_count = len(kept)

    def _read_events(self):
        with self.lock:
            if not os.path.exists(self.path):
                return []
            try:
                with open(self.path, 'r', encoding='utf-8') as f:
                    lines = f.readlines()
            except OSError:
                return []
        events = []
        for line in lines:
            line = line.strip()
            if not line:
                continue
            try:
                obj = json.loads(line)
            except ValueError:
                continue
            if isinstance(obj, dict) and obj.get('ts') and obj.get('type'):
                events.append(obj)
        return events

    def summary(self, days=30, users_map=None):
        try:
            days = int(days)
        except (TypeError, ValueError):
            days = 30
        days = max(1, min(days, 365))
        users_map = users_map or {}

        today = self.now().date()
        dates = [(today - timedelta(days=i)).isoformat() for i in range(days - 1, -1, -1)]
        start_date = dates[0]
        today_str = today.isoformat()
        week_start = (today - timedelta(days=6)).isoformat()

        all_events = self._read_events()
        window_events = []
        active_users_7d = set()
        today_views = 0
        today_users = set()

        for ev in all_events:
            d = str(ev.get('ts', ''))[:10]
            t = ev.get('type', '')
            u = ev.get('user', '')
            if d >= week_start and d <= today_str and t != 'login_fail' and u:
                active_users_7d.add(u)
            if d == today_str:
                if t == 'pageview':
                    today_views += 1
                if t != 'login_fail' and u:
                    today_users.add(u)
            if start_date <= d <= today_str:
                window_events.append(ev)

        daily_map = {
            d: {'date': d, 'views': 0, 'users': set(), 'logins': 0, 'exports': 0}
            for d in dates
        }
        user_stats = {}
        page_stats = {}
        country_stats = {}

        total_views = 0
        total_logins = 0
        failed_logins = 0
        total_exports = 0
        unique_users = set()
        unique_ips = set()

        for ev in window_events:
            ts = str(ev.get('ts', ''))
            d = ts[:10]
            t = ev.get('type', '')
            u = ev.get('user', '')
            role = ev.get('role', '')
            ip = ev.get('ip', '')
            country = ev.get('country', '')
            pkey = _page_key(ev)

            bucket = daily_map.get(d)
            if t == 'login_fail':
                failed_logins += 1
                continue

            if u:
                unique_users.add(u)
                if bucket is not None:
                    bucket['users'].add(u)
                us = user_stats.get(u)
                if us is None:
                    meta = users_map.get(u) or {}
                    us = {
                        'user': u,
                        'displayName': meta.get('displayName') or u,
                        'role': meta.get('role') or role,
                        'views': 0,
                        'logins': 0,
                        'exports': 0,
                        'lastSeen': ts,
                        'lastIp': ip,
                        'countries': Counter(),
                    }
                    user_stats[u] = us
                if ts >= us['lastSeen']:
                    us['lastSeen'] = ts
                    if ip:
                        us['lastIp'] = ip
                if country:
                    us['countries'][country] += 1

            if ip:
                unique_ips.add(ip)

            if t == 'pageview':
                total_views += 1
                if bucket is not None:
                    bucket['views'] += 1
                if u:
                    user_stats[u]['views'] += 1
                if pkey:
                    ps = page_stats.get(pkey)
                    if ps is None:
                        ps = {'page': pkey, 'label': PAGE_LABELS.get(pkey, PAGE_LABELS.get(ev.get('page', ''), pkey)), 'views': 0, 'users': set()}
                        page_stats[pkey] = ps
                    ps['views'] += 1
                    if u:
                        ps['users'].add(u)
                if country:
                    cs = country_stats.get(country)
                    if cs is None:
                        cs = {'country': country, 'views': 0, 'users': set()}
                        country_stats[country] = cs
                    cs['views'] += 1
                    if u:
                        cs['users'].add(u)
            elif t == 'login_ok':
                total_logins += 1
                if bucket is not None:
                    bucket['logins'] += 1
                if u:
                    user_stats[u]['logins'] += 1
            elif t == 'export':
                total_exports += 1
                if bucket is not None:
                    bucket['exports'] += 1
                if u:
                    user_stats[u]['exports'] += 1

        daily = [
            {
                'date': d,
                'views': daily_map[d]['views'],
                'uniqueUsers': len(daily_map[d]['users']),
                'logins': daily_map[d]['logins'],
                'exports': daily_map[d]['exports'],
            }
            for d in dates
        ]

        by_user = []
        for us in user_stats.values():
            top_country = us['countries'].most_common(1)[0][0] if us['countries'] else ''
            by_user.append({
                'user': us['user'],
                'displayName': us['displayName'],
                'role': us['role'],
                'views': us['views'],
                'logins': us['logins'],
                'exports': us['exports'],
                'lastSeen': us['lastSeen'],
                'lastIp': us['lastIp'],
                'topCountry': top_country,
            })
        by_user.sort(key=lambda r: (-(r['views'] + r['logins']), -r['exports'], r['user']))

        by_page = [
            {'page': ps['page'], 'label': ps['label'], 'views': ps['views'], 'uniqueUsers': len(ps['users'])}
            for ps in page_stats.values()
        ]
        by_page.sort(key=lambda r: (-r['views'], r['page']))

        by_country = [
            {'country': cs['country'], 'views': cs['views'], 'uniqueUsers': len(cs['users'])}
            for cs in country_stats.values()
        ]
        by_country.sort(key=lambda r: (-r['views'], r['country']))

        recent = [
            {
                'ts': str(ev.get('ts', '')),
                'type': str(ev.get('type', '')),
                'user': str(ev.get('user', '')),
                'role': str(ev.get('role', '')),
                'ip': str(ev.get('ip', '')),
                'page': _page_key(ev),
                'country': str(ev.get('country', '')),
                'detail': str(ev.get('detail', '')),
            }
            for ev in reversed(window_events[-100:])
        ]

        return {
            'days': days,
            'totals': {
                'totalViews': total_views,
                'uniqueUsers': len(unique_users),
                'uniqueIps': len(unique_ips),
                'todayViews': today_views,
                'todayUsers': len(today_users),
                'activeUsers7d': len(active_users_7d),
                'totalLogins': total_logins,
                'failedLogins': failed_logins,
                'totalExports': total_exports,
            },
            'daily': daily,
            'byUser': by_user,
            'byPage': by_page,
            'byCountry': by_country,
            'recent': recent,
        }

    def export_csv(self, days=30):
        try:
            days = int(days)
        except (TypeError, ValueError):
            days = 30
        days = max(1, min(days, 365))

        today = self.now().date()
        start_date = (today - timedelta(days=days - 1)).isoformat()
        today_str = today.isoformat()

        events = [
            ev for ev in self._read_events()
            if start_date <= str(ev.get('ts', ''))[:10] <= today_str
        ]
        buf = io.StringIO()
        w = csv.writer(buf, lineterminator='\r\n')
        w.writerow(['时间', '事件类型', '账号', '角色', 'IP', '页面', '国家', '详情'])
        for ev in reversed(events):
            # 已鉴权事件的合法账号保留原样（如 USERNAME_RE 内的 @bot 需与账号列表对齐）；
            # 未鉴权 login_fail 或以 =/+/-/\t/\r 开头的账号按公式注入防护转义（审计 F-46 + P1-1）
            user = str(ev.get('user', ''))
            safe_user = (
                excel_safe(user)
                if (ev.get('type') == 'login_fail' or user.lstrip()[:1] in ('=', '+', '-', '\t', '\r'))
                else user
            )
            w.writerow([
                excel_safe(ev.get('ts', '')),
                excel_safe(ev.get('type', '')),
                safe_user,
                excel_safe(ev.get('role', '')),
                excel_safe(ev.get('ip', '')),
                excel_safe(_page_key(ev)),
                excel_safe(ev.get('country', '')),
                excel_safe(ev.get('detail', '')),
            ])
        return buf.getvalue().encode('utf-8-sig')
