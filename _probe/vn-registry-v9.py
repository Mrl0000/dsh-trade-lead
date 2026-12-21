# -*- coding: utf-8 -*-
"""
越南登记库 v9：意译 + 词序重排，能补回多少

v8 严格判定命中 21/41，落空的 20 家里有几家其实站内是有的，
只是查询词没造对。典型：

    VIET SON INFORMATIC   v6 只查了 VIET SON / VIỆT SƠN  → 命中一堆「SƠN HẢI」「SƠN PHONG」
                          实际站内有 CÔNG TY CỔ PHẦN TIN HỌC VIẾT SƠN，第 1 条

差别就两点：
    1. 行业词要翻成越南语（INFORMATIC → TIN HỌC）
    2. 越南语把行业词放前面（TIN HỌC + 字号，不是 字号 + TIN HỌC）

本脚本对 v8 的 20 家落空项，按这两条重新造查询词再打一次，
结果仍用 v8 的严格判定（剥法律形式与行业词后剩余实词必须完全相等，地名必须对上）。
"""
import sys, io, ssl, re, json, time, unicodedata, os, urllib.request, urllib.parse
from collections import Counter

sys.stdout = io.TextIOWrapper(sys.stdout.buffer, encoding='utf-8')

HERE = os.path.dirname(os.path.abspath(__file__))
V8 = os.path.join(HERE, 'vn-registry-result-v8.json')
OUT = os.path.join(HERE, 'vn-registry-result-v9.json')

CTX = ssl.create_default_context()
CTX.check_hostname = False
CTX.verify_mode = ssl.CERT_NONE
UA = ('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 '
      '(KHTML, like Gecko) Chrome/120.0 Safari/537.36')

LEGAL = {
    'COMPANY', 'LIMITED', 'LIABILITY', 'JOINT', 'STOCK', 'LTD', 'INC', 'CORP',
    'CORPORATION', 'BRANCH', 'OF', 'IN', 'AND', 'THE',
    'CONG', 'TY', 'TNHH', 'CP', 'PHAN', 'TRACH', 'NHIEM', 'HUU', 'HAN',
    'MOT', 'THANH', 'VIEN', 'CTY', 'CHI', 'NHANH', 'CO', 'MTV',
}

# 英→越 行业词。只翻确定的，不猜。
IND_MAP = {
    'INFORMATIC': 'TIN HỌC', 'INFORMATION': 'TIN HỌC',
    'TECHNOLOGY': 'CÔNG NGHỆ', 'TECH': 'CÔNG NGHỆ',
    'INDUSTRIAL': 'CÔNG NGHIỆP', 'INDUSTRIES': 'CÔNG NGHIỆP',
    'INDUSTRY': 'CÔNG NGHIỆP',
    'ELECTRONIC': 'ĐIỆN TỬ', 'ELECTRONICS': 'ĐIỆN TỬ',
    'COMPONENT': 'LINH KIỆN', 'COMPONENTS': 'LINH KIỆN',
    'COMPUTER': 'MÁY TÍNH', 'MOTOR': 'ĐỘNG CƠ',
    'BREWERIES': 'BIA', 'BREWERY': 'BIA',
    'AUTO': 'Ô TÔ', 'AUTOMOTIVE': 'Ô TÔ',
    'TRANSPOWER': 'TRUYỀN TẢI ĐIỆN',
    'MANUFACTURING': 'SẢN XUẤT',
    'TRADING': 'THƯƠNG MẠI', 'SERVICE': 'DỊCH VỤ',
    'SOFTWARE': 'PHẦN MỀM', 'NETWORK': 'MẠNG',
    'DISTRIBUTION': 'PHÂN PHỐI', 'STEEL': 'THÉP',
    'PRECISION': 'CHÍNH XÁC', 'ENGINEERING': 'KỸ THUẬT',
    'SOLUTION': 'GIẢI PHÁP', 'SOLUTIONS': 'GIẢI PHÁP',
    'SYSTEM': 'HỆ THỐNG', 'SYSTEMS': 'HỆ THỐNG',
    'PACKAGING': 'BAO BÌ', 'PLASTIC': 'NHỰA',
}
IND_VI = set()
for v in IND_MAP.values():
    for w in v.split():
        IND_VI.add(w)

GEO = {
    'VIETNAM', 'VIET', 'NAM', 'SAIGON', 'HANOI', 'HAIPHONG', 'DANANG',
    'BINHDUONG', 'DONGNAI', 'BACNINH', 'NGHEAN', 'THAINGUYEN', 'VINHPHUC',
    'HUNGYEN', 'HADONG', 'VANTRUNG', 'BARIA', 'VUNGTAU', 'QUANGNINH',
    'HAIDUONG', 'BACGIANG', 'THAIBINH', 'NAMDINH', 'HUE', 'CANTHO',
    'DONGTHAP', 'LONGAN', 'TIENGIANG', 'ANGIANG',
}
GEO_PAIRS = {('DA', 'NANG'), ('NGHE', 'AN'), ('HAI', 'PHONG'), ('VIET', 'NAM'),
             ('BINH', 'DUONG'), ('DONG', 'NAI'), ('BAC', 'NINH'),
             ('THAI', 'NGUYEN'), ('VINH', 'PHUC'), ('HUNG', 'YEN'),
             ('HA', 'DONG'), ('VAN', 'TRUNG'), ('HA', 'NOI'), ('SAI', 'GON')}


def deacc(s):
    s = unicodedata.normalize('NFD', str(s))
    s = ''.join(c for c in s if unicodedata.category(c) != 'Mn')
    return s.replace('Đ', 'D').replace('đ', 'd').upper()


def squash(s):
    return re.sub(r'[^A-Z0-9]', '', deacc(s))


def words(name):
    raw = re.sub(r'[^A-Za-z0-9\u00C0-\u1EF9 ]', ' ', str(name))
    return [w for w in raw.split() if w]


def join_geo(toks):
    out, i = [], 0
    while i < len(toks):
        if i + 1 < len(toks) and (toks[i], toks[i + 1]) in GEO_PAIRS:
            out.append(toks[i] + toks[i + 1])
            i += 2
        else:
            out.append(toks[i])
            i += 1
    return out


def core(name):
    toks = [squash(w) for w in join_geo([deacc(w) for w in words(name)])]
    return [t for t in toks if t and t not in LEGAL and t not in IND_VI
            and len(t) >= 2 and t not in IND_MAP and t not in GEO]


def geo_of(name):
    toks = [squash(w) for w in join_geo([deacc(w) for w in words(name)])]
    return {t for t in toks if t in GEO}


def judge(q, c):
    qc, cc = core(q), core(c)
    if not qc or sorted(qc) != sorted(cc):
        return False
    qg = geo_of(q)
    if qg and not (qg & geo_of(c)):
        return False
    return True


def build_queries(name):
    """按「去行业词取实词 + 行业词翻越南语 + 行业词前置」造查询词组。"""
    toks = [w.upper() for w in words(name)]
    brand, inds = [], []
    for t in toks:
        base = deacc(t)
        if base in LEGAL or base in GEO:
            continue
        if t in IND_MAP or base in IND_MAP:
            inds.append(IND_MAP.get(t) or IND_MAP.get(base))
        elif base not in LEGAL:
            brand.append(t)
    qs = []
    if brand:
        b = ' '.join(brand)
        qs.append(b)                                  # 纯字号
        for ind in dict.fromkeys(inds):
            qs.append(f'{ind} {b}')                   # 行业词前置（越南语语序）
            qs.append(f'{b} {ind}')                   # 行业词后置（英文语序）
    return list(dict.fromkeys(qs))


def fetch(q):
    body = urllib.parse.urlencode({'q': q}).encode()
    req = urllib.request.Request(
        'https://www.tratencongty.com/', data=body,
        headers={'User-Agent': UA, 'Accept-Language': 'vi,en',
                 'Content-Type': 'application/x-www-form-urlencoded'})
    with urllib.request.urlopen(req, timeout=25, context=CTX) as r:
        h = r.read().decode('utf-8', 'ignore')
    h = re.sub(r'<script[\s\S]*?</script>', ' ', h)
    h = re.sub(r'<style[\s\S]*?</style>', ' ', h)
    txt = re.sub(r'\s+', ' ', re.sub(r'<[^>]+>', ' ', h))
    m = re.search(r'Có (\d+) doanh nghiệp phù hợp', txt)
    total = int(m.group(1)) if m else 0
    # 每条记录形如：公司名  Mã số thuế: - Đại diện pháp luật: 姓名  Địa chỉ: 地址
    recs = re.findall(
        r'(CÔNG TY[^:]{4,90}?)\s*Mã số thuế[^Đ]*?Đại diện pháp luật:\s*([^Đ]{0,60}?)\s*Địa chỉ:\s*([^|]{0,120})',
        txt)
    out = []
    for comp, rep, addr in recs:
        comp = re.sub(r'\s+', ' ', comp).strip()
        if re.search(r'NỘP HỘ|NỘP THAY|THẦU CHÍNH|THẦU PHỤ|LIÊN DANH', comp, re.I):
            continue
        out.append({'company': comp, 'legal_rep': rep.strip(), 'address': addr.strip()})
    return total, out


def main():
    prev = json.load(open(V8, encoding='utf-8'))
    results = []
    recovered = []

    print('=' * 100)
    print('越南登记库 v9：对 v8 落空项重造查询词（行业词翻越南语 + 前置）')
    print('=' * 100)

    for row in prev:
        if row['status'] == 'hit':
            results.append(row)
            continue

        name = row['name']
        qs = build_queries(name)
        got = None
        used = None
        for q in qs:
            try:
                total, recs = fetch(q)
            except Exception as e:
                print(f'    ! 请求失败 {q}: {e}')
                continue
            for rank, c in enumerate(recs, 1):
                if judge(name, c['company']):
                    got = {**c, 'rank': rank, 'variant': f'v9:{q}'}
                    used = q
                    break
            time.sleep(0.55)
            if got:
                break

        if got:
            recovered.append(row['id'])
            results.append({
                'id': row['id'], 'name': name, 'status': 'hit',
                'legal_rep': got['legal_rep'],
                'matched_company': got['company'],
                'address': got['address'],
                'variant': got['variant'], 'rank': got['rank'],
            })
            print(f"{row['id']} ✔ 补回  q={used}")
            print(f"          {name[:56]}")
            print(f"       → {got['company'][:62]}")
            print(f"         代表人 {got['legal_rep'][:34]}")
        else:
            results.append({'id': row['id'], 'name': name, 'status': 'no_hit'})
            print(f"{row['id']} ✗ 仍落空  {name[:52]}   (试过 {len(qs)} 组查询词)")

    n = len(results)
    hits = [r for r in results if r['status'] == 'hit']
    v8h = [r for r in prev if r['status'] == 'hit']
    print('\n' + '=' * 100)
    print(f'v8 命中            {len(v8h)}/{n} = {len(v8h) * 100 / n:.1f}%')
    print(f'v9 命中（含补回）  {len(hits)}/{n} = {len(hits) * 100 / n:.1f}%')
    print(f'本轮补回           {len(recovered)} 家：{", ".join(recovered) if recovered else "无"}')
    print(f'净增              +{len(hits) - len(v8h)} 家，'
          f'+{(len(hits) - len(v8h)) * 100 / n:.1f} 个百分点')
    print('\n排名分布:', dict(Counter(r['rank'] for r in hits)))

    json.dump(results, open(OUT, 'w', encoding='utf-8'), ensure_ascii=False, indent=2)
    print(f'\n明细: {OUT}')


if __name__ == '__main__':
    main()
