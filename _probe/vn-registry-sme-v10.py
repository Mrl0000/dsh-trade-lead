# -*- coding: utf-8 -*-
"""
越南登记库 v10：换样本 —— 测「真正想挖的客户」而不是外资工厂

前 41 家样本是从海关数据里直接拿的，绝大多数是外资工厂/原厂代工
（Luxshare、Goertek、Wistron、Sony、Sharp、Panasonic…）。
这些公司恰恰是 S2 清洗要剔掉的同行与原厂，不是目标客户。

这次换成越南本土 IT/存储 分销零售商 —— 真正会买 SATA SSD 的那批 SME。
名单是真实公司，用它们自己的越南语字号去查。

判定与 v8/v9 一致：剥掉法律形式与行业词后，剩余实词集合必须完全相等。
"""
import sys, io, ssl, re, json, time, unicodedata, os, urllib.request, urllib.parse
from collections import Counter

sys.stdout = io.TextIOWrapper(sys.stdout.buffer, encoding='utf-8')

HERE = os.path.dirname(os.path.abspath(__file__))
OUT = os.path.join(HERE, 'vn-registry-sme-v10.json')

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
    'TM', 'DV', 'TMDV', 'SX', 'XD', 'DT', 'PT', 'KD',
}
IND_VI = {
    'TIN', 'HOC', 'CONG', 'NGHE', 'CONGNGHE', 'NGHIEP', 'CONGNGHIEP',
    'DIEN', 'TU', 'DIENTU', 'LINH', 'KIEN', 'LINHKIEN', 'MAY', 'TINH',
    'MAYTINH', 'THUONG', 'MAI', 'THUONGMAI', 'DICH', 'VU', 'DICHVU',
    'PHAN', 'MEM', 'PHANMEM', 'MANG', 'PHANPHOI', 'PHOI', 'KY', 'THUAT',
    'KYTHUAT', 'GIAI', 'PHAP', 'GIAIPHAP', 'HE', 'THONG', 'THONGHE',
    'SAN', 'XUAT', 'SANXUAT', 'DAU', 'DAUTU', 'TU', 'VIEN', 'THONGVIEN',
    'SO', 'HOA', 'SOHOA', 'THE', 'GIOI', 'THEGIOI', 'VI', 'TINH', 'VITINH',
    'TONG', 'KHO', 'TRUNG', 'TAM', 'TRUNGTAM', 'TRI', 'TUE', 'TRITUE',
    'COMPUTER', 'INFORMATIC', 'INFORMATION', 'TECHNOLOGY', 'TECH',
    'INDUSTRIAL', 'ELECTRONIC', 'ELECTRONICS', 'DIGITAL', 'SOFTWARE',
    'NETWORK', 'SOLUTION', 'SOLUTIONS', 'SYSTEM', 'SYSTEMS', 'TRADING',
    'SERVICE', 'MANUFACTURING', 'INDUSTRY', 'INDUSTRIES', 'STORAGE',
}
GEO = {
    'VIETNAM', 'VIET', 'NAM', 'SAIGON', 'HANOI', 'HAIPHONG', 'DANANG',
    'BINHDUONG', 'DONGNAI', 'BACNINH', 'NGHEAN', 'THAINGUYEN', 'DAKLAC',
    'DAKNONG', 'LAMDONG', 'KHANHHOA', 'QUANGNINH', 'HUE', 'CANTHO',
}
GEO_PAIRS = {('DA', 'NANG'), ('NGHE', 'AN'), ('HAI', 'PHONG'), ('VIET', 'NAM'),
             ('BINH', 'DUONG'), ('DONG', 'NAI'), ('BAC', 'NINH'),
             ('THAI', 'NGUYEN'), ('HA', 'NOI'), ('SAI', 'GON'),
             ('DAK', 'LAC'), ('DAK', 'NONG'), ('HA', 'DONG')}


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
            and len(t) >= 2 and t not in GEO]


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
    recs = re.findall(
        r'(CÔNG TY[^:]{4,90}?)\s*Mã số thuế[^Đ]*?Đại diện pháp luật:\s*([^Đ]{0,60}?)\s*Địa chỉ:\s*([^|]{0,120})',
        txt)
    out = []
    for comp, rep, addr in recs:
        comp = re.sub(r'\s+', ' ', comp).strip()
        if re.search(r'NỘP HỘ|NỘP THAY|THẦU CHÍNH|THẦU PHỤ|LIÊN DANH', comp, re.I):
            continue
        out.append({'company': comp, 'legal_rep': rep.strip(),
                    'address': addr.strip()})
    return total, out


# 真实的越南本土 IT / 存储 分销零售商。
# 判断依据：这些是越南消费级与商用 IT 市场的主要渠道商，SSD 是它们的常备品类。
SAMPLE = [
    ('PHONG VŨ', 'phongvu.vn', '越南最大 IT 零售连锁'),
    ('GEARVN', 'gearvn.com', 'PC/游戏硬件零售连锁'),
    ('HANOICOMPUTER', 'hanoicomputercorp.com', '北越 IT 分销'),
    ('AN PHÁT', 'anphat.com.vn', 'IT 零售与分销'),
    ('TÂN DOANH', 'tandoanh.vn', 'IT 零售'),
    ('XUÂN VINH', 'xuanvinh.vn', 'IT 分销，代理多品牌存储'),
    ('TRẦN ANH', 'trananh.vn', 'IT 零售连锁'),
    ('HOÀNG HÀ', 'hoanghapc.vn', 'IT 零售'),
    ('NGUYỄN CÔNG', 'nguyencongpc.vn', 'PC 零售'),
    ('THINKPRO', 'thinkpro.vn', '笔记本/存储零售'),
    ('VI TÍNH 24H', 'vitinh24h.vn', 'IT 零售'),
    ('KTC COMPUTER', 'ktccomputer.vn', 'IT 零售'),
    ('TIN HỌC NGÔI SAO', 'nkstar.com.vn', 'IT 零售与分销'),
    ('MAI HOÀNG', 'maihoang.com.vn', 'IT 分销（v8 已确认）'),
    ('VIẾT SƠN', 'vietson.com', 'IT 分销（站内已确认）'),
    ('PICO', 'pico.vn', 'IT 零售'),
    ('LÊ BẢO MINH', 'lebaominh.vn', 'IT 分销'),
    ('SAIBACK', 'saiback.com', '存储/内存专业分销'),
    ('MEMORY ZONE', 'memoryzone.vn', '存储专业零售'),
    ('TÍN THÀNH', 'tinthanh.vn', 'IT 分销'),
]


def main():
    print('=' * 100)
    print('越南登记库 v10：本土 SME 样本（目标客户，不是外资工厂）')
    print('=' * 100)

    results = []
    for brand, site, note in SAMPLE:
        # 只查字号本身。v9 已经证明：加描述词、加国名、音译，都是减分项。
        try:
            total, recs = fetch(brand)
        except Exception as e:
            print(f'{brand:<18} ! 请求失败 {e}')
            results.append({'brand': brand, 'site': site, 'note': note,
                            'status': 'error'})
            time.sleep(0.6)
            continue

        hit = None
        for rank, c in enumerate(recs, 1):
            if judge(brand, c['company']):
                hit = {**c, 'rank': rank}
                break

        if hit:
            results.append({'brand': brand, 'site': site, 'note': note,
                            'status': 'hit', 'legal_rep': hit['legal_rep'],
                            'matched_company': hit['company'],
                            'address': hit['address'], 'rank': hit['rank'],
                            'listed_total': total})
            print(f'{brand:<18} ✔ 总{total:<6} 第{hit["rank"]}条  {hit["company"][:52]}')
            print(f'{"":<18}   代表人 {hit["legal_rep"][:40]}')
        else:
            results.append({'brand': brand, 'site': site, 'note': note,
                            'status': 'no_hit', 'listed_total': total,
                            'top': [c['company'][:60] for c in recs[:3]]})
            top = recs[0]['company'][:48] if recs else '-'
            print(f'{brand:<18} ✗ 总{total:<6} 首条 {top}')
        time.sleep(0.6)

    n = len(results)
    ok = [r for r in results if r['status'] == 'hit']
    print('\n' + '=' * 100)
    print(f'本土 SME 样本命中 {len(ok)}/{n} = {len(ok) * 100 / n:.1f}%')
    print(f'对比：混装样本（外资工厂为主）v9 = 61.0%')
    json.dump(results, open(OUT, 'w', encoding='utf-8'), ensure_ascii=False, indent=2)
    print(f'\n明细: {OUT}')


if __name__ == '__main__':
    main()
