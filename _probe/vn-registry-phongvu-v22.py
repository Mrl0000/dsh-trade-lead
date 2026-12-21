# -*- coding: utf-8 -*-
"""
越南登记库 v22：PHONG VŨ 到底是不是误配

v21 发现按「PHONG VŨ」查有 218 条，v10 取的那条（Ngô Văn Danh，Cần Thơ）
只是其中一条。phongvu.vn 是越南最大的电脑连锁之一，主体不该在 Cần Thơ。

本脚本换几个查询词，把所有返回里落在胡志明市与河内的挑出来，看有没有更像主体的。
"""
import sys, io, ssl, re, json, time, os, urllib.request, urllib.parse

sys.stdout = io.TextIOWrapper(sys.stdout.buffer, encoding='utf-8')

HERE = os.path.dirname(os.path.abspath(__file__))
OUT = os.path.join(HERE, 'vn-registry-phongvu-v22.json')

CTX = ssl.create_default_context()
CTX.check_hostname = False
CTX.verify_mode = ssl.CERT_NONE
UA = ('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 '
      '(KHTML, like Gecko) Chrome/120.0 Safari/537.36')

QUERIES = ['PHONG VŨ', 'CÔNG TY CỔ PHẦN PHONG VŨ',
           'CÔNG TY TNHH THƯƠNG MẠI DỊCH VỤ PHONG VŨ',
           'PHONG VU', 'CÔNG TY PHONG VŨ']

BIG = ('Hồ Chí Minh', 'Hà Nội')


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


results = {}
for q in QUERIES:
    print(f'=== 查 "{q}"')
    try:
        total, recs = query(q)
    except Exception as e:
        print(f'    失败 {type(e).__name__}')
        continue
    print(f'    总={total}  解析 {len(recs)} 条')
    big = []
    for c, rep, a in recs:
        tag = ''
        if any(b.lower() in a.lower() for b in BIG):
            tag = '  ← 大城市'
            big.append({'company': c, 'rep': rep, 'address': a})
        print(f'    {c[:62]}  ({rep[:22]}){tag}')
        print(f'        {a[:74]}')
    results[q] = {'total': total,
                  'records': [{'company': c, 'rep': r, 'address': a}
                              for c, r, a in recs],
                  'bigCity': big}
    time.sleep(0.7)
    print()

json.dump(results, open(OUT, 'w', encoding='utf-8'), ensure_ascii=False, indent=2)
print('结果已写入', OUT)
