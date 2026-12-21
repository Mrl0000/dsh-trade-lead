# -*- coding: utf-8 -*-
"""
越南登记库 v14：把官网取字号的路径做扎实

v13 试了「官网 → 字号 → 登记库」，20 家里 11 家未命中的有 1 家（MAI HOÀNG）救回来了，
但抓取成功率太低：7 家首页直接抓不下来，另外几家提取到的字号是页脚版权行。

本版改三处：
    1. 跟随重定向、忽略证书、超时放宽，并试 http 与 www 组合
    2. 除了「CÔNG TY ...」还抓 GPĐKKD / MST 后面的数字（营业执照号＝税号前 10 位）
    3. 只把「看起来像公司全名」的候选送进登记库：含 CÔNG TY 且长度 ≥ 15 且不含版权符号

目的不是把命中率做到多高，而是确定一件事：
未命中到底是「站里没有」还是「查询词没造对」。这决定接入方式。
"""
import sys, io, ssl, re, json, time, os, urllib.request, urllib.parse, urllib.error

sys.stdout = io.TextIOWrapper(sys.stdout.buffer, encoding='utf-8')

HERE = os.path.dirname(os.path.abspath(__file__))
OUT = os.path.join(HERE, 'vn-registry-brand2legal-v14.json')

CTX = ssl.create_default_context()
CTX.check_hostname = False
CTX.verify_mode = ssl.CERT_NONE
UA = ('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 '
      '(KHTML, like Gecko) Chrome/120.0 Safari/537.36')

MISSES = [
    ('HANOICOMPUTER', ['hanoicomputercorp.com', 'hanoicomputer.vn']),
    ('AN PHÁT', ['anphat.com.vn']),
    ('TÂN DOANH', ['tandoanh.vn']),
    ('THINKPRO', ['thinkpro.vn']),
    ('VI TÍNH 24H', ['vitinh24h.vn', 'vitinh24h.com']),
    ('KTC COMPUTER', ['ktccomputer.vn', 'ktccomputer.vn']),
    ('VIẾT SƠN', ['vietson.com', 'vietson.vn']),
    ('SAIBACK', ['saiback.com']),
    ('MEMORY ZONE', ['memoryzone.vn', 'memoryzone.com.vn']),
    ('TÍN THÀNH', ['tinthanh.vn', 'tinthanh.com']),
]

NUM_RE = re.compile(
    r'(?:MST|Mã\s*số\s*thuế|Ma so thue|GPĐKKD|GPKD|Giấy\s*phép\s*ĐKKD|ĐKKD)'
    r'\s*[:\-]?\s*(\d{10}(?:[-\s]?\d{2,3})?)', re.IGNORECASE)
CO_RE = re.compile(r'(CÔNG\s+TY[^\n<>{}|]{6,110})', re.IGNORECASE)


def fetch(url):
    req = urllib.request.Request(url, headers={
        'User-Agent': UA,
        'Accept-Language': 'vi,en',
        'Accept': 'text/html,application/xhtml+xml',
    })
    with urllib.request.urlopen(req, timeout=30, context=CTX) as r:
        return r.read()


def decode(raw):
    for enc in ('utf-8', 'cp1258', 'latin-1'):
        try:
            t = raw.decode(enc)
            if t.count('\ufffd') > 20:
                continue
            return t
        except Exception:
            continue
    return raw.decode('utf-8', 'ignore')


def candidates_from(html):
    txt = re.sub(r'<script[\s\S]*?</script>', ' ', html)
    txt = re.sub(r'<style[\s\S]*?</style>', ' ', txt)
    txt = re.sub(r'<[^>]+>', '\n', txt)
    txt = txt.replace('&amp;', '&').replace('&nbsp;', ' ')
    txt = re.sub(r'[ \t\r]+', ' ', txt)

    nums = []
    for m in NUM_RE.finditer(txt):
        v = re.sub(r'[^0-9]', '', m.group(1))
        if len(v) >= 10 and v not in nums:
            nums.append(v)

    names = []
    for m in CO_RE.finditer(txt):
        v = re.sub(r'\s+', ' ', m.group(1)).strip(' -–—,.;:')
        if len(v) < 15 or len(v) > 120:
            continue
        if any(bad in v for bad in ('©', 'Copyright', 'Bản quyền', 'phối hợp',
                                    'được', 'chúng tôi', '...')):
            continue
        if v not in names:
            names.append(v)
    return nums[:4], names[:5]


def registry_query(s, n=4):
    body = urllib.parse.urlencode({'q': s}).encode()
    req = urllib.request.Request(
        'https://www.tratencongty.com/', data=body,
        headers={'User-Agent': UA,
                 'Content-Type': 'application/x-www-form-urlencoded',
                 'Accept-Language': 'vi,en'})
    with urllib.request.urlopen(req, timeout=30, context=CTX) as r:
        h = r.read().decode('utf-8', 'ignore')
    txt = re.sub(r'\s+', ' ', re.sub(r'<[^>]+>', ' ', h))
    m = re.search(r'Có (\d+) doanh nghiệp phù hợp', txt)
    total = int(m.group(1)) if m else 0
    recs = re.findall(
        r'(CÔNG TY[^:]{4,90}?)\s*Mã số thuế[^Đ]*?Đại diện pháp luật:\s*([^Đ]{0,60}?)\s*Địa chỉ:\s*([^|]{0,110})',
        txt)
    return total, [(c.strip(), r.strip(), a.strip()[:70]) for c, r, a in recs][:n]


results = []
rescued = 0
for brand, domains in MISSES:
    print(f'=== {brand}')
    entry = {'brand': brand, 'domains': domains, 'fetched': None,
             'nums': [], 'names': [], 'queries': []}
    html = None
    for d in domains:
        for scheme in ('https://', 'https://www.', 'http://', 'http://www.'):
            try:
                html = decode(fetch(scheme + d))
                entry['fetched'] = scheme + d
                break
            except Exception as e:
                entry.setdefault('errors', []).append(f'{scheme}{d}: {type(e).__name__}')
        if html:
            break
    if not html:
        print('  首页抓取全部失败', entry.get('errors', [])[:3])
        results.append(entry)
        print()
        continue

    nums, names = candidates_from(html)
    entry['nums'] = nums
    entry['names'] = names
    print(f'  已抓 {entry["fetched"]}')
    print(f'  数字候选 {nums or "-"}')
    for n in names[:3]:
        print(f'  字号候选 {n[:76]}')

    got = False
    for q in nums[:2] + names[:3]:
        try:
            total, recs = registry_query(q)
        except Exception as e:
            print(f'  查 "{q[:50]}" 失败 {type(e).__name__}')
            entry['queries'].append({'q': q, 'error': type(e).__name__})
            continue
        mark = '命中' if total else '无'
        print(f'  查 "{q[:50]}" → 总={total} {mark}')
        for c, rep, a in recs[:2]:
            print(f'      {c[:62]}  代表人 {rep[:22]}')
        entry['queries'].append({'q': q, 'total': total,
                                 'records': [{'company': c, 'rep': rep, 'address': a}
                                             for c, rep, a in recs]})
        if total and not got:
            got = True
            rescued += 1
        time.sleep(0.6)
    results.append(entry)
    print()

json.dump(results, open(OUT, 'w', encoding='utf-8'), ensure_ascii=False, indent=2)
print(f'11 家未命中里救回 {rescued} 家')
print('结果已写入', OUT)
