# -*- coding: utf-8 -*-
"""
越南登记库 v13：v10 未命中的 11 家，为什么查不到

v10 用品牌词查，20 家里有 11 家报「0 条」。猜测不是站里没有，
而是品牌词不是字号 —— 越南零售商的官网通常会在页脚印
「CÔNG TY TNHH ...」和「MST: 0312345678」两样东西。

本脚本做两步：
    1. 抓官网首页，从页脚/页内提取字号候选与税号（MST）
    2. 拿提取到的字号与税号去登记库查，看能不能命中

如果能命中，说明 v10 的低命中是查询词的问题，不是渠道覆盖的问题，
而且给出了确定可自动化的取词路径（官网 → 税号 → 登记库）。
"""
import sys, io, ssl, re, json, time, os, urllib.request, urllib.parse

sys.stdout = io.TextIOWrapper(sys.stdout.buffer, encoding='utf-8')

HERE = os.path.dirname(os.path.abspath(__file__))
OUT = os.path.join(HERE, 'vn-registry-brand2legal-v13.json')

CTX = ssl.create_default_context()
CTX.check_hostname = False
CTX.verify_mode = ssl.CERT_NONE
UA = ('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 '
      '(KHTML, like Gecko) Chrome/120.0 Safari/537.36')

MISSES = [
    ('HANOICOMPUTER', 'hanoicomputercorp.com'),
    ('AN PHÁT', 'anphat.com.vn'),
    ('TÂN DOANH', 'tandoanh.vn'),
    ('THINKPRO', 'thinkpro.vn'),
    ('VI TÍNH 24H', 'vitinh24h.vn'),
    ('KTC COMPUTER', 'ktccomputer.vn'),
    ('MAI HOÀNG', 'maihoang.com.vn'),
    ('VIẾT SƠN', 'vietson.com'),
    ('SAIBACK', 'saiback.com'),
    ('MEMORY ZONE', 'memoryzone.vn'),
    ('TÍN THÀNH', 'tinthanh.vn'),
]

MST_RE = re.compile(r'(?:MST|Mã\s*số\s*thuế|Ma so thue)\s*[:\-]?\s*(\d{10}(?:[-\s]?\d{3})?)',
                    re.IGNORECASE)
CO_RE = re.compile(r'(CÔNG TY[^\n<>{}]{4,110}?)(?=\s*(?:<|\||MST|Mã số|Địa chỉ|ĐT|Tel|Phone|Email|\r|\n|$))',
                   re.IGNORECASE)


def fetch(url):
    req = urllib.request.Request(url, headers={'User-Agent': UA,
                                              'Accept-Language': 'vi,en'})
    with urllib.request.urlopen(req, timeout=25, context=CTX) as r:
        raw = r.read()
    for enc in ('utf-8', 'cp1258', 'latin-1'):
        try:
            return raw.decode(enc, 'ignore')
        except Exception:
            continue
    return raw.decode('utf-8', 'ignore')


def to_text(h):
    h = re.sub(r'<script[\s\S]*?</script>', ' ', h)
    h = re.sub(r'<style[\s\S]*?</style>', ' ', h)
    return re.sub(r'[ \t]+', ' ', re.sub(r'<[^>]+>', '\n', h))


def registry_query(s, n=5):
    body = urllib.parse.urlencode({'q': s}).encode()
    req = urllib.request.Request(
        'https://www.tratencongty.com/', data=body,
        headers={'User-Agent': UA,
                 'Content-Type': 'application/x-www-form-urlencoded',
                 'Accept-Language': 'vi,en'})
    with urllib.request.urlopen(req, timeout=25, context=CTX) as r:
        h = r.read().decode('utf-8', 'ignore')
    txt = re.sub(r'\s+', ' ', re.sub(r'<[^>]+>', ' ', h))
    m = re.search(r'Có (\d+) doanh nghiệp phù hợp', txt)
    total = int(m.group(1)) if m else 0
    recs = re.findall(
        r'(CÔNG TY[^:]{4,90}?)\s*Mã số thuế[^Đ]*?Đại diện pháp luật:\s*([^Đ]{0,60}?)\s*Địa chỉ:\s*([^|]{0,110})',
        txt)
    return total, [(c.strip(), r.strip(), a.strip()[:70]) for c, r, a in recs][:n]


results = []
for brand, site in MISSES:
    print(f'=== {brand}  {site}')
    entry = {'brand': brand, 'site': site, 'homepage': None,
             'mst': [], 'companyNames': [], 'queries': []}
    for scheme in ('https://', 'https://www.'):
        try:
            html = fetch(scheme + site)
            entry['homepage'] = scheme + site
            break
        except Exception as e:
            entry.setdefault('errors', []).append(f'{scheme}{site}: {e}')
            html = None
    if not html:
        print('  首页抓取失败')
        results.append(entry)
        print()
        continue

    txt = to_text(html)
    msts = []
    for m in MST_RE.finditer(txt):
        v = re.sub(r'[^0-9]', '', m.group(1))
        if v not in msts:
            msts.append(v)
    names = []
    for m in CO_RE.finditer(txt):
        v = re.sub(r'\s+', ' ', m.group(1)).strip()
        if 8 <= len(v) <= 120 and v not in names:
            names.append(v)
    entry['mst'] = msts[:4]
    entry['companyNames'] = names[:6]
    print(f'  税号 {msts[:4] or "-"}')
    for n in names[:3]:
        print(f'  字号候选 {n[:74]}')

    for q in msts[:2] + names[:2]:
        try:
            total, recs = registry_query(q)
        except Exception as e:
            print(f'  查 "{q[:50]}" 失败 {e}')
            entry['queries'].append({'q': q, 'error': str(e)})
            continue
        hit = '命中' if total else '无'
        print(f'  查 "{q[:52]}" → 总={total} {hit}')
        for c, rep, a in recs[:2]:
            print(f'      {c[:64]}  代表人 {rep[:24]}')
        entry['queries'].append({'q': q, 'total': total,
                                 'records': [{'company': c, 'rep': rep, 'address': a}
                                             for c, rep, a in recs]})
        time.sleep(0.6)
    results.append(entry)
    print()

json.dump(results, open(OUT, 'w', encoding='utf-8'), ensure_ascii=False, indent=2)
print('结果已写入', OUT)
