# -*- coding: utf-8 -*-
"""
越南登记库 v12：核实 v10 剩下五个命中

v11 已核实四家，结论：
    PHONG VŨ     查询词就是全名，唯一一条，确认真命中
    PICO         v10 命中的 PICO TECHNOLOGY VIỆT NAM 与品牌方「Công ty Cổ phần PICO」不是同一主体
    HOÀNG HÀ     v10 命中的公司在平阳，品牌方在河内，同名不同家
    NGUYỄN CÔNG  v10 命中的「KỶ NGUYÊN CỘNG」只剩一个音对得上，误配

本脚本核实剩下五家：GEARVN、XUÂN VINH、TRẦN ANH、TIN HỌC NGÔI SAO、LÊ BẢO MINH。
做法：拿 v10 匹配到的全名再查一次，同时列出同名候选，用地址与代表人判断是不是同一家。
不写判定逻辑，只打印，人工定。
"""
import sys, io, ssl, re, json, time, os, urllib.request, urllib.parse

sys.stdout = io.TextIOWrapper(sys.stdout.buffer, encoding='utf-8')

HERE = os.path.dirname(os.path.abspath(__file__))
OUT = os.path.join(HERE, 'vn-registry-verify-v12.json')

CTX = ssl.create_default_context()
CTX.check_hostname = False
CTX.verify_mode = ssl.CERT_NONE
UA = ('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 '
      '(KHTML, like Gecko) Chrome/120.0 Safari/537.36')


def query(s, n=8):
    body = urllib.parse.urlencode({'q': s}).encode()
    req = urllib.request.Request(
        'https://www.tratencongty.com/', data=body,
        headers={'User-Agent': UA,
                 'Content-Type': 'application/x-www-form-urlencoded',
                 'Accept-Language': 'vi,en'})
    with urllib.request.urlopen(req, timeout=25, context=CTX) as r:
        h = r.read().decode('utf-8', 'ignore')
    h = re.sub(r'<script[\s\S]*?</script>', ' ', h)
    h = re.sub(r'<style[\s\S]*?</style>', ' ', h)
    txt = re.sub(r'\s+', ' ', re.sub(r'<[^>]+>', ' ', h))
    m = re.search(r'Có (\d+) doanh nghiệp phù hợp', txt)
    total = int(m.group(1)) if m else 0
    recs = re.findall(
        r'(CÔNG TY[^:]{4,90}?)\s*Mã số thuế[^Đ]*?Đại diện pháp luật:\s*([^Đ]{0,60}?)\s*Địa chỉ:\s*([^|]{0,110})',
        txt)
    return total, [(c.strip(), r.strip(), a.strip()[:90]) for c, r, a in recs][:n]


# 品牌 / 官网所在城市 / v10 报出的公司全名 / 补充查询词
CASES = [
    ('GEARVN', 'Hồ Chí Minh',
     'CÔNG TY TNHH THƯƠNG MẠI GEARVN',
     ['CÔNG TY TNHH THƯƠNG MẠI GEARVN']),
    ('XUÂN VINH', 'Hồ Chí Minh',
     'CÔNG TY TNHH TM DV XUÂN VĨNH',
     ['CÔNG TY TNHH TM DV XUÂN VĨNH', 'XUÂN VĨNH']),
    ('TRẦN ANH', 'Hà Nội',
     'CÔNG TY TNHH THƯƠNG MẠI DỊCH VỤ CÔNG NGHỆ TRẦN ANH',
     ['CÔNG TY TNHH THƯƠNG MẠI DỊCH VỤ CÔNG NGHỆ TRẦN ANH']),
    ('TIN HỌC NGÔI SAO', 'Quảng Ngãi',
     'CÔNG TY TNHH MỘT THÀNH VIÊN CÔNG NGHỆ - TIN HỌC NGÔI SAO',
     ['CÔNG TY TNHH MỘT THÀNH VIÊN CÔNG NGHỆ - TIN HỌC NGÔI SAO']),
    ('LÊ BẢO MINH', 'Hồ Chí Minh',
     'CÔNG TY CỔ PHẦN THƯƠNG MẠI LÊ BẢO MINH',
     ['CÔNG TY CỔ PHẦN THƯƠNG MẠI LÊ BẢO MINH', 'LÊ BẢO MINH']),
]

results = []
for brand, city, matched, queries in CASES:
    print(f'=== {brand}  品牌方在 {city}')
    print(f'    v10 报的是 {matched}')
    entry = {'brand': brand, 'brandCity': city, 'v10Matched': matched, 'probes': []}
    for s in queries:
        try:
            total, recs = query(s)
        except Exception as e:
            print(f'  {s}  查询失败 {e}')
            entry['probes'].append({'q': s, 'error': str(e)})
            continue
        print(f'  --- "{s}"  总={total}')
        for i, (c, rep, a) in enumerate(recs, 1):
            exact = '同' if c.strip() == matched.strip() else ' '
            print(f'      {i}. [{exact}] {c[:68]}')
            print(f'             代表人 {rep[:30]}  地址 {a[:54]}')
        entry['probes'].append({'q': s, 'total': total,
                                'records': [{'company': c, 'rep': rep, 'address': a}
                                            for c, rep, a in recs]})
        time.sleep(0.6)
    results.append(entry)
    print()

json.dump(results, open(OUT, 'w', encoding='utf-8'), ensure_ascii=False, indent=2)
print('结果已写入', OUT)
