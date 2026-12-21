# -*- coding: utf-8 -*-
"""
越南登记库 v18：验证「官网税号 → 登记库按税号查」这条确定性路径

v14 意外发现：拿税号当查询词，返回的唯一一条就是那家公司。
v17 想反向比对税号失败了——登记库的结果列表不带税号。
但反向比对本来就不必要：如果在登记库能按税号查到唯一一条，那条就是答案。

本脚本验证三件事：
    1. 按税号查是否稳定返回 1 条（拿 5 个已知税号试）
    2. 返回的公司名与品牌方是否对得上（人工看即可，不写判定）
    3. 拿一个不存在的税号试，确认「查不到」是干净的空结果而不是报错或乱给

这条路径如果成立，登记库接入就不需要任何品牌词改写与模糊判定，
只需要一个前提：目标公司有官网且官网上印了税号。
"""
import sys, io, ssl, re, json, time, os, urllib.request, urllib.parse

sys.stdout = io.TextIOWrapper(sys.stdout.buffer, encoding='utf-8')

HERE = os.path.dirname(os.path.abspath(__file__))
OUT = os.path.join(HERE, 'vn-registry-taxquery-v18.json')

CTX = ssl.create_default_context()
CTX.check_hostname = False
CTX.verify_mode = ssl.CERT_NONE
UA = ('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 '
      '(KHTML, like Gecko) Chrome/120.0 Safari/537.36')

# 品牌, 官网税号, 官网, 预期公司名（人工核对用）
CASES = [
    ('THINKPRO', '0107273909', 'thinkpro.vn', 'CÔNG TY TNHH CÔNG NGHỆ THINK VIỆT NAM'),
    ('VI TÍNH 24H', '0316337070', 'vitinh24h.com', 'CÔNG TY TNHH TM VÀ DV TIN HỌC HUY AN PHÁT'),
    ('MEMORY ZONE', '0311427563', 'memoryzone.com.vn', 'CÔNG TY TNHH DỊCH VỤ TIN HỌC SIÊU TỐC'),
    ('XUÂN VINH', '0400557356', 'xuanvinh.vn', '（官网税号，需核对归属）'),
    ('PICO', '0110485438', 'pico.vn', '（官网税号，需核对归属）'),
    # 假税号：越南税号是 10 位，前 2 位是省代码。用 99 开头，不存在
    ('假税号对照', '9999999999', '-', '应为 0 条'),
]


def query(s):
    body = urllib.parse.urlencode({'q': s}).encode()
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
        r'Đại diện pháp luật:\s*([^Đ]{0,60}?)\s*Địa chỉ:\s*([^|]{0,140})', txt)
    return total, [(c.strip(), r.strip(), a.strip()[:110]) for c, r, a in recs]


results = []
for brand, mst, site, expect in CASES:
    print(f'=== {brand}  税号 {mst}  官网 {site}')
    print(f'    预期 {expect}')
    try:
        total, recs = query(mst)
    except Exception as e:
        print(f'    查询失败 {type(e).__name__}: {e}')
        results.append({'brand': brand, 'taxId': mst, 'error': type(e).__name__})
        print()
        continue
    print(f'    返回 总={total}  解析到 {len(recs)} 条')
    for c, rep, a in recs[:3]:
        print(f'      {c[:70]}')
        print(f'        代表人 {rep[:28]}  地址 {a[:60]}')
    results.append({'brand': brand, 'taxId': mst, 'site': site, 'expected': expect,
                    'total': total,
                    'records': [{'company': c, 'rep': rep, 'address': a}
                                for c, rep, a in recs[:3]]})
    time.sleep(0.7)
    print()

json.dump(results, open(OUT, 'w', encoding='utf-8'), ensure_ascii=False, indent=2)
single = sum(1 for r in results if r.get('total') == 1)
print(f'按税号查返回唯一一条：{single}/{len(results)}')
print('结果已写入', OUT)
