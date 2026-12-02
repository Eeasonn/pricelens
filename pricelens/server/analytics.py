# ============================================================
# 访问与操作统计（纯 Python 标准库，线程安全 JSONL 持久化）。
# - 落盘路径：<data_dir>/analytics-events.jsonl
# - 事件类型：login_ok / login_fail / logout / pageview / export / write / import
# - 超过 50,000 行时自动裁剪，保留最新 40,000 行（原子替换）。
# - summary(days, users_map) 输出与前端 AnalyticsSummary 精确对齐。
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
    'config:backups': '备份恢复',
    'config:users': '账号与权限',
    'config:analytics': '访问运营',
}


def _now_iso():
    return datetime.now().strftime('%Y-%m-%d %H:%M:%S')


def _clean_str(val, max_len=200):
    if val is None:
        return ''
    s = str(val).replace('\r', ' ').replace('\n', ' ').strip()
    return s[:max_len]


def _page_key(ev):
    page = ev.get('page') or ''
    section = ev.get('section') or ''
    if page == 'config' and section:
        return f'{page}:{section}'
    return page


class Analytics:
    def __init__(self, data_dir):
        os.makedirs(data_dir, exist_ok=True)
        self.path = os.path.join(data_dir, 'analytics-events.jsonl')
        self.lock = threading.Lock()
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
            'ts': _clean_str(ev.get('ts'), 32) or _now_iso(),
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
        with open(tmp, 'w', encoding='utf-8') as f:
            f.writelines(kept)
        os.replace(tmp, self.path)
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

        today = datetime.now().date()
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
                if not us['role'] and role:
                    us['role'] = role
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

        today = datetime.now().date()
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
            w.writerow([
                ev.get('ts', ''),
                ev.get('type', ''),
                ev.get('user', ''),
                ev.get('role', ''),
                ev.get('ip', ''),
                _page_key(ev),
                ev.get('country', ''),
                ev.get('detail', ''),
            ])
        return buf.getvalue().encode('utf-8-sig')
