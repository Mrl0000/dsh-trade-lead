# -*- coding: utf-8 -*-
"""
工商登记库可用性批量测试

目的：验证「用爬虫查各国登记库/聚合站，能否拿到法定代表人姓名」。
输出：每个国家、每个站点的可查性、命中率、拿到什么字段、耗时。

只做读取，不写任何业务数据。
"""
import sys, io, ssl, time, re, urllib.parse, urllib.request
from datetime import datetime

sys.stdout = io.TextIOWrapper(sys.stdout.buffer, encoding='utf-8')
ctx = ssl.create_default_context(); ctx.check_hostname = False; ctx.verify_mode = ssl.CERT_NONE
UA = ('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 '
      '(KHTML, like Gecko) Chrome/120.0 Safari/537.36')


def fetch(url, data=None, timeout=25):
    """GET 或 POST，返回 (状态, 正文, 耗时秒)。"""
    t0 = time.time()
    try:
        if data is None:
            req = urllib.request.Request(url, headers={
                'User-Agent': UA, 'Accept-Language': 'vi,en,zh',
            })
        else:
            body = urllib.parse.urlencode(data).encode()
            req = urllib.request.Request(url, data=body, headers={
                'User-Agent': UA,
                'Content-Type': 'application/x-www-form-urlencoded',
                'Accept-Language': 'vi,en,zh',
            })
        with urllib.request.urlopen(req, timeout=timeout, context=ctx) as r:
            return ('ok', r.read().decode('utf-8', 'ignore'), time.time() - t0)
    except Exception as e:
        return (type(e).__name__, str(e)[:80], time.time() - t0)


def strip_html(h):
    h = re.sub(r'<script[\s\S]*?</script>', ' ', h)
    h = re.sub(r'<style[\s\S]*?</style>', ' ', h)
    return re.sub(r'<[^>]+>', ' ', h)


# ---------------------------------------------------------------- 站点适配器
# 每个适配器：给定公司名，返回 [{name, legal_rep, tax_id, address, source}]

def vietnam_tratencongty(name):
    """越南聚合站。搜索引擎是站内 POST q=公司名。"""
    st, h, _ = fetch('https://www.tratencongty.com/', {'q': name})
    if st != 'ok':
        return [], st
    text = re.sub(r'\s+', ' ', strip_html(h))
    out = []
    # 模式：公司名 之后跟 税号 与 法定代表人
    for m in re.finditer(r'(CÔNG TY[^:]{5,90}?)\s+Mã số thuế:\s*([\d-]*)\s*-?\s*Đại diện pháp luật:\s*([A-ZÀ-Ỹ][^Đ]{2,40}?)\s*Địa chỉ:\s*(.{5,160}?)(?=Thành phố|Tỉnh|Có |Mã số|$)', text):
        out.append({
            'name': m.group(1).strip(),
            'tax_id': m.group(2).strip(),
            'legal_rep': m.group(3).strip(),
            'address': m.group(4).strip(),
            'source': 'tratencongty.com',
        })
    return out, 'ok'


def georgia_registry(name):
    """格鲁吉亚 enreg 公开检索。需要先拿 captcha/session，测试能否匿名检索。"""
    st, h, _ = fetch('https://enreg.reestri.gov.ge/main.php?c=m&m=search&l=en')
    if st != 'ok':
        return [], st
    # 判断页面是否含检索表单
    has_form = 'search' in h.lower() or 'input' in h.lower()
    if len(h) < 500:
        return [], f'blank(len={len(h)})'
    return [], 'need_session' if not has_form else 'form_present'


def tanzania_brela(name):
    """坦桑尼亚 BRELA。先看公开检索是否开放。"""
    q = urllib.parse.quote(name)
    st, h, _ = fetch(f'https://www.brela.go.tz/index.php/search?search={q}')
    if st != 'ok':
        return [], st
    text = re.sub(r'\s+', ' ', strip_html(h))
    out = []
    if 'result' in text.lower() or 'found' in text.lower():
        out.append({'raw_hint': text[:200], 'source': 'brela.go.tz'})
    return out, 'ok'


def malaysia_ssm(name):
    """马来西亚 SSM 官网，先看有无公开检索。"""
    st, h, _ = fetch('https://www.ssm.com.my/Pages/Search/SearchCompany.aspx')
    if st != 'ok':
        return [], st
    return [], f'status_page(len={len(h)})'


TESTS = [
    # (国家, 公司名, 适配器)
    ('越南', 'Thép Mê Lin', vietnam_tratencongty),
    ('越南', 'Hòa Phát', vietnam_tratencongty),
    ('越南', 'Tôn Hoa Sen', vietnam_tratencongty),
    ('越南', 'Pomina Steel', vietnam_tratencongty),
    ('越南', 'Nam Kim', vietnam_tratencongty),
    ('格鲁吉亚', 'Rustavi Steel', georgia_registry),
    ('坦桑尼亚', 'Melin', tanzania_brela),
    ('马来西亚', 'Andesb', malaysia_ssm),
]


def main():
    print('=' * 78)
    print('工商登记库可用性测试')
    print('时间:', datetime.now().strftime('%Y-%m-%d %H:%M:%S'))
    print('=' * 78)

    stats = {}
    for country, comp, fn in TESTS:
        rows, status = fn(comp)
        key = f'{country}/{fn.__name__}'
        s = stats.setdefault(key, {'tries': 0, 'hits': 0, 'status': set()})
        s['tries'] += 1
        s['status'].add(str(status))
        if rows and any(r.get('legal_rep') for r in rows):
            s['hits'] += 1

        print(f'\n[{country}] {comp}  -> {status}')
        if rows:
            for r in rows:
                if r.get('legal_rep'):
                    print(f"    ✔ 法定代表人: {r['legal_rep']}")
                    print(f"      公司名: {r['name']}")
                    print(f"      税号: {r.get('tax_id') or '—'}")
                    print(f"      地址: {(r.get('address') or '—')[:70]}")
                    print(f"      来源: {r['source']}")
                else:
                    print(f"    ? {r}")
        else:
            print('    （无结构化结果）')

    print('\n' + '=' * 78)
    print('汇总')
    print('=' * 78)
    print(f"{'站点':<40}{'尝试':>5}{'拿到代表人':>11}{'状态':>12}")
    for k, s in sorted(stats.items()):
        print(f"{k:<40}{s['tries']:>5}{s['hits']:>11}{','.join(sorted(s['status']))[:12]:>12}")


if __name__ == '__main__':
    main()
