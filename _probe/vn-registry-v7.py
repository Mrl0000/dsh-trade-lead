# -*- coding: utf-8 -*-
"""
越南登记库 v7：精确匹配规则

v5 拿到 30 条「命中」，人工核对只有约 21 条是真的。
v6 把候选和 5 个特征全存了下来，我逐条标了 72 个候选的对错。

标完之后看出一条规则：真命中的公司名，在**剥掉法律形式 + 行业词 + 地名**之后，
剩下的实词集合与输入**完全相等**。

    输入 SYNNEX FPT DISTRIBUTION   -> {SYNNEX, FPT}
    命中 PHÂN PHỐI SYNNEX FPT      -> 剥 PHÂN PHỐI -> {SYNNEX, FPT}   相等 ✓

    输入 SPRING PERMANENT COMPUTER -> {SPRING, PERMANENT}
    命中 SPRING LETTER             -> {SPRING, LETTER}                不等 ✗

对照「品牌词覆盖率」这类软指标，相等判定没有中间地带，不会误放。

本脚本用 v6 已采集的候选做离线验证，不再请求网络。
"""
import sys, io, json, re, unicodedata, os
from collections import Counter

sys.stdout = io.TextIOWrapper(sys.stdout.buffer, encoding='utf-8')

HERE = os.path.dirname(os.path.abspath(__file__))
IN = os.path.join(HERE, 'vn-registry-candidates-v6.json')
OUT = os.path.join(HERE, 'vn-registry-result-v7.json')

FAKE = re.compile(r'NỘP HỘ|ĐƠN VỊ NỘP HỘ|NỘP HỘ THUẾ|NỘP THAY|THẦU CHÍNH|THẦU PHỤ|LIÊN DANH', re.I)

# 剥除集合：法律形式 + 行业词 + 地名，中英越三语
STRIP = {
    # 法律形式 英
    'COMPANY', 'LIMITED', 'LIABILITY', 'JOINT', 'STOCK', 'CO', 'LTD', 'INC',
    'CORP', 'CORPORATION', 'BRANCH', 'OF', 'IN', 'AND', 'THE', 'MTV',
    # 法律形式 越
    'CONG', 'TY', 'TNHH', 'CO', 'PHAN', 'TRACH', 'NHIEM', 'HUU', 'HAN',
    'MOT', 'THANH', 'VIEN', 'CP', 'CTY', 'CHI', 'NHANH',
    # 行业词 英
    'INFORMATIC', 'INFORMATION', 'TECHNOLOGY', 'TECH', 'INDUSTRIAL',
    'INDUSTRIES', 'ELECTRONIC', 'ELECTRONICS', 'COMPONENT', 'COMPONENTS',
    'COMPUTER', 'MOTOR', 'BREWERIES', 'BREWERY', 'AUTO', 'AUTOMOTIVE',
    'TRANSPOWER', 'MANUFACTURING', 'TRADING', 'SERVICE', 'SOFTWARE',
    'NETWORK', 'DISTRIBUTION', 'ENGINEERING', 'PRECISION', 'STEEL',
    'PACKAGING', 'PLASTIC', 'TEXTILE', 'GARMENT', 'FOOD', 'SOLUTION',
    'SOLUTIONS', 'SYSTEM', 'SYSTEMS', 'PRODUCT', 'PRODUCTS', 'INDUSTRY',
    # 行业词 越
    'TIN', 'HOC', 'CONGNGHE', 'CONG', 'NGHE', 'CONGNGHIEP', 'NGHIEP',
    'DIENTU', 'DIEN', 'TU', 'LINHKIEN', 'LINH', 'KIEN', 'MAYTINH', 'MAY',
    'TINH', 'DONGCO', 'DONG', 'CO', 'BIA', 'OTO', 'TRUYENTAI', 'TRUYEN',
    'TAI', 'SANXUAT', 'SAN', 'XUAT', 'THUONGMAI', 'THUONG', 'MAI',
    'DICHVU', 'DICH', 'VU', 'PHANMEM', 'PHAN', 'MEM', 'MANG', 'PHANPHOI',
    'PHOI', 'KYTHUAT', 'KY', 'THUAT', 'CHINHXAC', 'CHINH', 'XAC', 'THEP',
    'BAOBI', 'BAO', 'BI', 'NHUA', 'DETMAY', 'DET', 'MAY', 'MAYMAC',
    'THUCPHAM', 'THUC', 'PHAM', 'GIAIPHAP', 'GIAI', 'PHAP', 'HE', 'THONG',
    'THONGMINH', 'MINH', 'DIENLANH', 'LANH',
    # 地名
    'VIETNAM', 'VIET', 'NAM', 'SAIGON', 'HANOI', 'HAIPHONG', 'DANANG',
    'BINHDUONG', 'BINH', 'DUONG', 'DONGNAI', 'DONG', 'NAI', 'BACNINH',
    'BAC', 'NINH', 'NGHEAN', 'NGHE', 'AN', 'THAINGUYEN', 'THAI', 'NGUYEN',
    'VINHPHUC', 'VINH', 'PHUC', 'HUNGYEN', 'HUNG', 'YEN', 'HADONG', 'HA',
    'VANTRUNG', 'VAN', 'TRUNG', 'NHA', 'NHAT', 'JAPAN', 'KOREA', 'CHINA',
    'SINGAPORE', 'HAIPHONG', 'PHONG', 'HAI', 'NOI', 'HOANG', 'SAI', 'GON',
}


def deacc(s):
    s = unicodedata.normalize('NFD', str(s))
    s = ''.join(c for c in s if unicodedata.category(c) != 'Mn')
    return s.replace('Đ', 'D').replace('đ', 'd').upper()


def squash(s):
    """去掉所有非字母数字，用于处理 ĐÀ NẴNG / DANANG / DA NANG 这类写法差异。"""
    return re.sub(r'[^A-Z0-9]', '', deacc(s))


def core_tokens(s):
    """剥掉法律形式/行业词/地名，返回剩余实词集合（用 squash 归并多词）。"""
    raw = re.sub(r'[^A-Za-z0-9À-ỹĐđ ]', ' ', str(s))
    out = []
    for w in raw.split():
        w = deacc(w)
        if not w or w in STRIP:
            continue
        if len(w) < 2:
            continue
        out.append(squash(w))
    return set(out)


def core(s):
    """把余下实词拼成一个字符串，处理「DA NANG」这类被拆开的地名。"""
    toks = sorted(core_tokens(s))
    return '|'.join(toks)


def judge(query_name, cand_company):
    q = core(query_name)
    c = core(cand_company)
    if not q:
        return False, 'query_empty'
    if q == c:
        return True, 'exact'
    return False, 'differs'


def main():
    data = json.load(open(IN, encoding='utf-8'))
    print('=' * 96)
    print('越南登记库 v7：精确实词匹配')
    print('=' * 96)

    results = []
    for acc in data:
        name = acc['name']
        best = None
        for cand in acc['candidates']:
            if cand['fake'] or not cand['legal_rep']:
                continue
            ok, how = judge(name, cand['company'])
            if ok:
                best = cand
                break

        if best:
            results.append({
                'id': acc['id'], 'name': name, 'status': 'hit',
                'legal_rep': best['legal_rep'],
                'matched_company': best['company'],
                'address': best['address'],
                'variant': best['variant'], 'rank': best['rank'],
            })
            print(f"{acc['id']} ✔ 第{best['rank']}条 {name[:40]:<40} → {best['legal_rep'][:28]}")
        else:
            results.append({'id': acc['id'], 'name': name, 'status': 'no_hit'})
            print(f"{acc['id']} ✗ {name[:40]}")

    n = len(results)
    hits = [r for r in results if r['status'] == 'hit']
    print('\n' + '=' * 96)
    print(f'命中 {len(hits)}/{n} = {len(hits) * 100 / n:.1f}%')
    print('\n排名分布：', dict(Counter(r['rank'] for r in hits)))
    print('写法分布：', dict(Counter(r['variant'] for r in hits)))

    json.dump(results, open(OUT, 'w', encoding='utf-8'), ensure_ascii=False, indent=2)
    print(f'\n明细: {OUT}')


if __name__ == '__main__':
    main()
