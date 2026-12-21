# -*- coding: utf-8 -*-
"""
越南登记库 v20：用「官网自述字号 vs 登记库字号」做最终裁决

前面 19 版都卡在同一件事：怎么判断「查到的公司」就是「品牌方那家公司」。
v18 证明了最硬的判据是税号，但只有部分官网印税号。

本脚本试第二条硬判据：越南公司官网的页脚几乎都会印自己的法定全名。
    - 从首页/联系我们/关于我们/政策页抽所有「CÔNG TY ...」候选
    - 与登记库返回的公司名做去法律形式后的实词集合比较
    - 相等 → 同一家；不等 → 不是

对 v10 报的 9 家命中全部跑一遍，同时对照 v18 已知为误配的 PICO。
"""
import sys, io, ssl, re, json, time, os, unicodedata, urllib.request, urllib.parse

sys.stdout = io.TextIOWrapper(sys.stdout.buffer, encoding='utf-8')

HERE = os.path.dirname(os.path.abspath(__file__))
OUT = os.path.join(HERE, 'vn-registry-namecheck-v20.json')

CTX = ssl.create_default_context()
CTX.check_hostname = False
CTX.verify_mode = ssl.CERT_NONE
UA = ('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 '
      '(KHTML, like Gecko) Chrome/120.0 Safari/537.36')

CASES = [
    ('PHONG VŨ', ['phongvu.vn'], 'CÔNG TY TNHH SẢN XUẤT ĐẦU TƯ THƯƠNG MẠI DỊCH VỤ PHONG VŨ'),
    ('GEARVN', ['gearvn.com'], 'CÔNG TY TNHH THƯƠNG MẠI GEARVN'),
    ('XUÂN VINH', ['xuanvinh.vn'], 'CÔNG TY TNHH TM DV XUÂN VĨNH'),
    ('TRẦN ANH', ['trananh.vn'], 'CÔNG TY TNHH THƯƠNG MẠI DỊCH VỤ CÔNG NGHỆ TRẦN ANH'),
    ('HOÀNG HÀ', ['hoanghapc.vn'], 'CÔNG TY TNHH TMDV HOÀNG HÀ'),
    ('NGUYỄN CÔNG', ['nguyencongpc.vn'], 'CÔNG TY CỔ PHẦN KỶ NGUYÊN CỘNG'),
    ('TIN HỌC NGÔI SAO', ['nkstar.com.vn'], 'CÔNG TY TNHH MỘT THÀNH VIÊN CÔNG NGHỆ - TIN HỌC NGÔI SAO'),
    ('LÊ BẢO MINH', ['lebaominh.vn'], 'CÔNG TY CỔ PHẦN THƯƠNG MẠI LÊ BẢO MINH'),
    ('PICO', ['pico.vn'], 'CÔNG TY TNHH PICO TECHNOLOGY VIỆT NAM'),
]

LEGAL = {
    'CONG', 'TY', 'TNHH', 'CP', 'CO', 'PHAN', 'TRACH', 'NHIEM', 'HUU', 'HAN',
    'MOT', 'THANH', 'VIEN', 'CTY', 'TM', 'DV', 'TMDV', 'SX', 'KD', 'VA', 'AND',
    'COMPANY', 'LIMITED', 'LIABILITY', 'JOINT', 'STOCK', 'LTD', 'INC', 'CORP',
    'CORPORATION', 'BRANCH', 'OF', 'IN', 'THE', '-',
}
# 行业通用词，比对时不作为区分依据
IND = {
    'TIN', 'HOC', 'CONG', 'NGHE', 'CONGNGHE', 'DIEN', 'TU', 'DIENTU',
    'THUONG', 'MAI', 'THUONGMAI', 'DICH', 'VU', 'DICHVU', 'MAY', 'TINH',
    'MAYTINH', 'PHAN', 'MEM', 'PHANMEM', 'SAN', 'XUAT', 'DAU', 'TU',
    'CONGNGHIEP', 'NGHIEP', 'LINH', 'KIEN', 'GIAI', 'PHAP', 'HE', 'THONG',
}


def strip_accents(s):
    s = s.replace('Đ', 'D').replace('đ', 'd')
    return ''.join(c for c in unicodedata.normalize('NFD', s)
                   if unicodedata.category(c) != 'Mn')


def tokens(name, drop_legal=True, drop_ind=False):
    t = strip_accents(name.upper())
    t = re.sub(r'[^A-Z0-9 ]', ' ', t)
    out = []
    for w in t.split():
        if drop_legal and w in LEGAL:
            continue
        if drop_ind and w in IND:
            continue
        if w not in out:
            out.append(w)
    return out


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


CO_RE = re.compile(r'(C[ÔO]NG\s+TY[^\n<>{}|]{6,120})', re.IGNORECASE)
BAD = ('©', 'Copyright', 'Bản quyền', 'phối hợp', 'chúng tôi', '...',
       'tuyển dụng', 'liên hệ', 'được', 'thành lập')


def site_names(brand, domains):
    found = []
    paths = ['', '/lien-he', '/gioi-thieu', '/contact', '/about',
             '/chinh-sach-bao-hanh', '/dieu-khoan']
    for d in domains:
        for p in paths:
            try:
                html = fetch('https://' + d + p)
            except Exception:
                continue
            txt = re.sub(r'<script[\s\S]*?</script>', ' ', html)
            txt = re.sub(r'<style[\s\S]*?</style>', ' ', txt)
            txt = re.sub(r'<[^>]+>', '\n', txt).replace('&amp;', '&')
            txt = re.sub(r'[ \t\r]+', ' ', txt)
            for m in CO_RE.finditer(txt):
                v = re.sub(r'\s+', ' ', m.group(1)).strip(' -–—,.;:')
                if len(v) < 15 or len(v) > 120:
                    continue
                if any(b in v for b in BAD):
                    continue
                if v not in found:
                    found.append(v)
            if len(found) >= 8:
                return found
    return found


results = []
tally = {'同': 0, '不同': 0, '官网无自述字号': 0}
for brand, domains, matched in CASES:
    print(f'=== {brand}')
    names = site_names(brand, domains)
    print(f'  官网自述字号 {len(names)} 个')
    for n in names[:4]:
        print(f'    {n[:78]}')
    mt = tokens(matched, drop_legal=True, drop_ind=False)
    mt_ni = tokens(matched, drop_legal=True, drop_ind=True)

    best = None
    for n in names:
        nt = tokens(n)
        nt_ni = tokens(n, drop_legal=True, drop_ind=True)
        if nt == mt or (mt_ni and nt_ni == mt_ni):
            best = n
            break
    if best:
        verdict = '同'
    elif not names:
        verdict = '官网无自述字号'
    else:
        verdict = '不同'
    tally[verdict] += 1
    print(f'  登记库报 {matched[:70]}')
    print(f'  → {verdict}' + (f'（{best[:66]}）' if best else ''))
    print()
    results.append({'brand': brand, 'matched': matched, 'siteNames': names[:8],
                    'verdict': verdict, 'sameAs': best})
    time.sleep(0.4)

json.dump(results, open(OUT, 'w', encoding='utf-8'), ensure_ascii=False, indent=2)
print('汇总', json.dumps(tally, ensure_ascii=False))
print('结果已写入', OUT)
