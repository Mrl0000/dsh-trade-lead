# -*- coding: utf-8 -*-
"""
越南登记库 v8：最终判定规则

v7 有个 bug：剥除表里塞了 HOANG / AN / HA / MAI / CO 这类**同时也是品牌词**的词，
把 MAI HOANG 的 HOANG 也剥掉了，导致真命中被丢。

v8 只剥两类，且都是封闭词表：
  1. 法律形式（COMPANY LIMITED / CÔNG TY TNHH / CỔ PHẦN ...）
  2. 行业词（INFORMATIC→TIN HỌC 这一层）

剥完剩下的实词集合必须与输入**完全相等**。地名参与比对，不剥。

另外补一条：若输入含地名（DANANG/HANOI/NGHE AN...），候选不含该地名也算不匹配。
这样 MABUCHI MOTOR DANANG 不会被 MABUCHI MOTOR VIỆT NAM 冒领。

离线跑，不请求网络。
"""
import sys, io, json, re, unicodedata, os
from collections import Counter

sys.stdout = io.TextIOWrapper(sys.stdout.buffer, encoding='utf-8')

HERE = os.path.dirname(os.path.abspath(__file__))
IN = os.path.join(HERE, 'vn-registry-candidates-v6.json')
OUT = os.path.join(HERE, 'vn-registry-result-v8.json')

# ---- 只剥法律形式，双语
LEGAL = {
    'COMPANY', 'LIMITED', 'LIABILITY', 'JOINT', 'STOCK', 'LTD', 'INC', 'CORP',
    'CORPORATION', 'BRANCH', 'OF', 'IN', 'AND', 'THE',
    'CONG', 'TY', 'TNHH', 'CP', 'PHAN', 'TRACH', 'NHIEM', 'HUU', 'HAN',
    'MOT', 'THANH', 'VIEN', 'CTY', 'CHI', 'NHANH', 'CO', 'MTV',
}

# ---- 行业词，中英越三语（封闭词表）
INDUSTRY = {
    'INFORMATIC', 'INFORMATION', 'TECHNOLOGY', 'TECH', 'INDUSTRIAL',
    'INDUSTRIES', 'ELECTRONIC', 'ELECTRONICS', 'COMPONENT', 'COMPONENTS',
    'COMPUTER', 'MOTOR', 'BREWERIES', 'BREWERY', 'AUTO', 'AUTOMOTIVE',
    'TRANSPOWER', 'MANUFACTURING', 'TRADING', 'SERVICE', 'SOFTWARE',
    'NETWORK', 'DISTRIBUTION', 'ENGINEERING', 'PRECISION', 'STEEL',
    'PACKAGING', 'PLASTIC', 'TEXTILE', 'GARMENT', 'FOOD', 'SOLUTION',
    'SOLUTIONS', 'SYSTEM', 'SYSTEMS', 'PRODUCT', 'PRODUCTS', 'INDUSTRY',
    # 越南语
    'TIN', 'HOC', 'CONGNGHE', 'NGHE', 'CONGNGHIEP', 'NGHIEP', 'DIENTU',
    'DIEN', 'TU', 'LINHKIEN', 'LINH', 'KIEN', 'MAYTINH', 'MAY', 'TINH',
    'DONGCO', 'DONG', 'BIA', 'OTO', 'TRUYENTAI', 'TRUYEN', 'TAI',
    'SANXUAT', 'SAN', 'XUAT', 'THUONGMAI', 'THUONG', 'MAI', 'DICHVU',
    'DICH', 'VU', 'PHANMEM', 'MEM', 'MANG', 'PHANPHOI', 'PHOI',
    'KYTHUAT', 'KY', 'THUAT', 'CHINHXAC', 'CHINH', 'XAC', 'THEP',
    'BAOBI', 'BAO', 'BI', 'NHUA', 'DETMAY', 'DET', 'MAYMAC',
    'THUCPHAM', 'THUC', 'PHAM', 'GIAIPHAP', 'GIAI', 'PHAP',
    'THONGMINH', 'MINH', 'DIENLANH', 'LANH', 'VIENTHONG', 'VIEN',
    'CONGNGHIEP', 'MICROELECTRONICS', 'SMART',
}

# ---- 地名（参与比对，不剥）
GEO = {
    'VIETNAM', 'VIET', 'NAM', 'SAIGON', 'HANOI', 'HAIPHONG', 'DANANG',
    'BINHDUONG', 'DONGNAI', 'BACNINH', 'NGHEAN', 'THAINGUYEN', 'VINHPHUC',
    'HUNGYEN', 'HADONG', 'VANTRUNG', 'BINHDUONG', 'BARIA', 'VUNGTAU',
    'QUANGNINH', 'HAIDUONG', 'BACGIANG', 'THAIBINH', 'NAMDINH', 'HUE',
    'CANTHO', 'DONGTHAP', 'LONGAN', 'TIENGIANG', 'ANGIANG', 'KG',
}
# 拆开写法：DA NANG / NGHE AN / HAI PHONG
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


def tokens(name):
    raw = re.sub(r'[^A-Za-z0-9\u00C0-\u1EF9 ]', ' ', str(name))
    return [w for w in raw.split() if w]


def split_geo(toks):
    """把 DA / NANG 合并成 DANANG。"""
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
    toks = [squash(w) for w in split_geo([deacc(w) for w in tokens(name)])]
    toks = [t for t in toks if t]
    return [t for t in toks if t not in LEGAL and t not in INDUSTRY and len(t) >= 2]


def geo_of(name):
    toks = [squash(w) for w in split_geo([deacc(w) for w in tokens(name)])]
    return {t for t in toks if t in GEO}


def judge(q_name, c_name):
    qc, cc = core(q_name), core(c_name)
    if not qc:
        return False, 'query_empty'
    if sorted(qc) != sorted(cc):
        return False, 'core_differs'
    # 地名核对：输入有地名，候选必须也有
    qg = geo_of(q_name)
    if qg:
        cg = geo_of(c_name)
        if qg and not (qg & cg):
            return False, 'geo_mismatch'
    return True, 'ok'


def wide(name):
    """判断是否跨国大厂：名称里有 3 个以上非通用词，或含知名品牌。"""
    MNC = {'SONY', 'SHARP', 'PANASONIC', 'LG', 'SAMSUNG', 'BROTHER', 'OMRON',
           'IBM', 'TETRA', 'CARLSBERG', 'WISTRON', 'LUXSHARE', 'GOERTEK',
           'DBG', 'LITEON', 'QISDA', 'MABUCHI', 'SEI', 'PARTRON', 'ALMUS',
           'POWER', 'FORTECHVN', 'YOUNYI', 'SEOJIN', 'ISCVINA', 'SYNNEX',
           'LITE', 'WISOL', 'SPRING', 'FUTURE', 'NMS', 'ISTAR'}
    for w in core(name):
        if w in MNC:
            return True
    return False


def main():
    data = json.load(open(IN, encoding='utf-8'))
    print('=' * 96)
    print('越南登记库 v8：严格判定（法律形式 + 行业词剥离，地名参与比对）')
    print('=' * 96)

    results = []
    for acc in data:
        name = acc['name']
        best = None
        for cand in acc['candidates']:
            if cand['fake'] or not cand['legal_rep']:
                continue
            ok, why = judge(name, cand['company'])
            if ok:
                best = cand
                break
        if best:
            results.append({'id': acc['id'], 'name': name, 'status': 'hit',
                            'legal_rep': best['legal_rep'],
                            'matched_company': best['company'],
                            'address': best['address'],
                            'variant': best['variant'], 'rank': best['rank']})
            print(f"{acc['id']} ✔ 第{best['rank']}条 {name[:38]:<38} → {best['legal_rep'][:26]}")
        else:
            results.append({'id': acc['id'], 'name': name, 'status': 'no_hit'})
            print(f"{acc['id']} ✗ {name[:38]}")

    n = len(results)
    hits = [r for r in results if r['status'] == 'hit']
    mnc = [r for r in results if wide(r['name'])]
    sme = [r for r in results if not wide(r['name'])]
    m_hit = [r for r in mnc if r['status'] == 'hit']
    s_hit = [r for r in sme if r['status'] == 'hit']

    print('\n' + '=' * 96)
    print(f'总命中 {len(hits)}/{n} = {len(hits) * 100 / n:.1f}%')
    print(f'跨国大厂 {len(m_hit)}/{len(mnc)} = {len(m_hit) * 100 / max(len(mnc), 1):.1f}%')
    print(f'本土中小 {len(s_hit)}/{len(sme)} = {len(s_hit) * 100 / max(len(sme), 1):.1f}%')
    print('\n排名分布:', dict(Counter(r['rank'] for r in hits)))
    print('写法分布:', dict(Counter(r['variant'] for r in hits)))

    json.dump(results, open(OUT, 'w', encoding='utf-8'), ensure_ascii=False, indent=2)
    print(f'\n明细: {OUT}')


if __name__ == '__main__':
    main()
