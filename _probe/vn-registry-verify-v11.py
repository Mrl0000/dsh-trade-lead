# -*- coding: utf-8 -*-
"""
越南登记库 v11：核实 v10 的三个可疑命中

v10 用 20 家越南本土 IT 零售/分销商测命中率，9 家报「命中」。
其中三家需要核实是不是真身：

    NGUYỄN CÔNG   → CÔNG TY CỔ PHẦN KỶ NGUYÊN CỘNG   只剩「CỘNG」一个音对得上
    PICO          → CÔNG TY TNHH PICO TECHNOLOGY VIỆT NAM
    HOÀNG HÀ      → CÔNG TY TNHH TMDV HOÀNG HÀ       同名公司极多

做法：直接按官网品牌词查，把前几条结果打出来人工看。
不写判定逻辑，避免再引入一层判断错误。
"""
import sys, io, ssl, re, json, time, os, urllib.request, urllib.parse

sys.stdout = io.TextIOWrapper(sys.stdout.buffer, encoding='utf-8')

HERE = os.path.dirname(os.path.abspath(__file__))
OUT = os.path.join(HERE, 'vn-registry-verify-v11.json')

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


CASES = [
    ('NGUYỄN CÔNG', 'nguyencongpc.vn',
     ['NGUYỄN CÔNG PC', 'NGUYEN CONG PC', 'CÔNG TY TNHH NGUYỄN CÔNG']),
    ('PICO', 'pico.vn',
     ['PICO', 'CÔNG TY CỔ PHẦN PICO', 'PICO VIỆT NAM']),
    ('HOÀNG HÀ', 'hoanghapc.vn',
     ['HOÀNG HÀ PC', 'CÔNG TY TNHH HOÀNG HÀ PC']),
    ('PHONG VŨ', 'phongvu.vn',
     ['CÔNG TY TNHH SẢN XUẤT ĐẦU TƯ THƯƠNG MẠI DỊCH VỤ PHONG VŨ']),
]

results = []
for brand, site, queries in CASES:
    print(f'=== {brand}  ({site})')
    entry = {'brand': brand, 'site': site, 'probes': []}
    for s in queries:
        try:
            total, recs = query(s)
        except Exception as e:
            print(f'  {s}  查询失败 {e}')
            entry['probes'].append({'q': s, 'error': str(e)})
            continue
        print(f'  --- "{s}"  总={total}')
        for i, (c, rep, a) in enumerate(recs, 1):
            print(f'      {i}. {c[:70]}')
            print(f'         代表人 {rep[:34]}  地址 {a[:52]}')
        entry['probes'].append({'q': s, 'total': total,
                                'records': [{'company': c, 'rep': rep, 'address': a}
                                            for c, rep, a in recs]})
        time.sleep(0.6)
    results.append(entry)
    print()

json.dump(results, open(OUT, 'w', encoding='utf-8'), ensure_ascii=False, indent=2)
print('结果已写入', OUT)
