# -*- coding: utf-8 -*-
"""
越南登记库 v23：定案 PHONG VŨ 与 LÊ BẢO MINH

v22 查出「PHONG VŨ」在库里有 218 条同名词号，v10 取的那条在 Cần Thơ，
而 phongvu.vn 是越南最大的电脑连锁之一，主体不该在小城市。

本脚本做两件事收尾：
    1. 换更具体的查询词，确认 phongvu.vn 的主体到底在不在库里
    2. 打印两家官网的 title 与描述，确认它们做的确实是 IT 零售，
       否则样本归类就错了，命中不命中都无意义
"""
import sys, io, ssl, re, json, time, os, urllib.request, urllib.parse

sys.stdout = io.TextIOWrapper(sys.stdout.buffer, encoding='utf-8')

HERE = os.path.dirname(os.path.abspath(__file__))
OUT = os.path.join(HERE, 'vn-registry-final-v23.json')

CTX = ssl.create_default_context()
CTX.check_hostname = False
CTX.verify_mode = ssl.CERT_NONE
UA = ('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 '
      '(KHTML, like Gecko) Chrome/120.0 Safari/537.36')

QUERIES = [
    'CÔNG TY CỔ PHẦN THƯƠNG MẠI DỊCH VỤ PHONG VŨ',
    'THƯƠNG MẠI DỊCH VỤ PHONG VŨ',
    'PHONG VŨ HOLDINGS',
    'CÔNG TY TNHH PHONG VŨ',
    'CÔNG TY CP PHONG VŨ',
]

SITES = ['phongvu.vn', 'lebaominh.vn', 'gearvn.com']


def fetch(url):
    req = urllib.request.Request(url, headers={'User-Agent': UA,
                                              'Accept-Language': 'vi,en'})
    with urllib.request.urlopen(req, timeout=25, context=CTX) as r:
        raw = r.read()
    for enc in ('utf-8', 'cp1258', 'latin-1'):
        try:
            t = raw.decode(enc)
            if t.count('\ufffd') < 20:
                return t
        except Exception:
            continue
    return raw.decode('utf-8', 'ignore')


def query(q):
    body = urllib.parse.urlencode({'q': q}).encode()
    req = urllib.request.Request(
        'https://www.tratencongty.com/', data=body,
        headers={'User-Agent': UA,
                 'Content-Type': 'application/x-www-form-urlencoded',
                 'Accept-Language': 'vi,en'})
    with urllib.request.urlopen(req, timeout=30, context=CTX) as r:
        h = r.read().decode('utf-8', 'ignore')
    h = re.sub(r'<script[\s\S]*?</script>', ' ', h)
    h = re.sub(r'<style[\s\S]*?</style>', ' ', h)
    txt = re.sub(r'\s+', ' ', re.sub(r'<[^>]+>', ' ', h))
    m = re.search(r'Có (\d+) doanh nghiệp phù hợp', txt)
    total = int(m.group(1)) if m else 0
    recs = re.findall(
        r'(CÔNG TY[^:]{4,95}?)\s*Mã\s*số\s*thuế[^Đ]*?'
        r'Đại diện pháp luật:\s*([^Đ]{0,60}?)\s*Địa chỉ:\s*([^|]{0,130})', txt)
    return total, [(c.strip(), r.strip(), a.strip()[:115]) for c, r, a in recs]


out = {'registry': {}, 'sites': {}}

print('=== 一、官网自述')
for s in SITES:
    try:
        html = fetch('https://' + s)
    except Exception as e:
        print(f'--- {s} 抓取失败 {type(e).__name__}')
        continue
    title = re.search(r'<title[^>]*>([\s\S]{0,200}?)</title>', html, re.I)
    desc = re.search(r'<meta[^>]+name=["\']description["\'][^>]+content=["\']([\s\S]{0,300}?)["\']',
                     html, re.I)
    t = re.sub(r'\s+', ' ', title.group(1)).strip() if title else '-'
    d = re.sub(r'\s+', ' ', desc.group(1)).strip() if desc else '-'
    print(f'--- {s}')
    print(f'    title {t[:110]}')
    print(f'    描述  {d[:150]}')
    # 找页面上出现的店名与「máy tính」「linh kiện」这类词
    body = re.sub(r'<[^>]+>', ' ', re.sub(r'<script[\s\S]*?</script>', ' ', html))
    body = re.sub(r'\s+', ' ', body).lower()
    hits = [k for k in ('máy tính', 'laptop', 'linh kiện', 'pc ', 'gaming',
                       'nội thất', 'bàn ghế', 'văn phòng phẩm') if k in body]
    print(f'    页面关键词 {hits}')
    out['sites'][s] = {'title': t, 'desc': d, 'keywords': hits}
print()

print('=== 二、PHONG VŨ 具体公司名')
for q in QUERIES:
    try:
        total, recs = query(q)
    except Exception as e:
        print(f'--- "{q}" 失败 {type(e).__name__}')
        continue
    print(f'--- "{q}"  总={total}  解析 {len(recs)}')
    for c, rep, a in recs[:5]:
        print(f'    {c[:64]}  ({rep[:20]})')
        print(f'        {a[:76]}')
    out['registry'][q] = {'total': total,
                          'records': [{'company': c, 'rep': r, 'address': a}
                                      for c, r, a in recs[:8]]}
    time.sleep(0.7)
    print()

json.dump(out, open(OUT, 'w', encoding='utf-8'), ensure_ascii=False, indent=2)
print('结果已写入', OUT)
