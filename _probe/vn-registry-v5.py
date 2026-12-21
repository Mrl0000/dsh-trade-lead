# -*- coding: utf-8 -*-
"""
越南登记库 v5：用法

v3/v4 的失败都在「判定」这一步，不在「查询」。
调试发现：正确的公司其实就在返回结果里，甚至是第 1 条，但我自己的打分把
多条候选压成同一个分数（max(40,...) 地板值），于是判成 ambiguous 全部丢弃。

v5 改用站点自身的相关性排序：
  - 站点按匹配度返回，第 1 条通常就是目标
  - 判定改为「品牌词必须出现在命中的公司名里」+「取排名最靠前的一条」
  - 记录排名，用于评估「取第 N 条」的准确率

同时把 v3 的品牌词法和 v4 的行业意译法合并成一个查询序列。
"""
import sys, io, ssl, json, time, re, unicodedata, urllib.parse, urllib.request, os
from datetime import datetime
from collections import Counter

sys.stdout = io.TextIOWrapper(sys.stdout.buffer, encoding='utf-8')
ctx = ssl.create_default_context(); ctx.check_hostname = False; ctx.verify_mode = ssl.CERT_NONE
UA = ('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 '
      '(KHTML, like Gecko) Chrome/120.0 Safari/537.36')

HERE = os.path.dirname(os.path.abspath(__file__))
IN = os.path.join(HERE, 'vn-accounts.json')
OUT = os.path.join(HERE, 'vn-registry-result-v5.json')

FAKE = re.compile(r'NỘP HỘ|ĐƠN VỊ NỘP HỘ|NỘP HỘ THUẾ|NỘP THAY', re.I)

INDUSTRY = {
    'INFORMATIC': 'TIN HỌC', 'INFORMATION': 'TIN HỌC',
    'TECHNOLOGY': 'CÔNG NGHỆ', 'TECH': 'CÔNG NGHỆ',
    'INDUSTRIAL': 'CÔNG NGHIỆP', 'INDUSTRIES': 'CÔNG NGHIỆP',
    'ELECTRONIC': 'ĐIỆN TỬ', 'ELECTRONICS': 'ĐIỆN TỬ',
    'COMPONENTS': 'LINH KIỆN', 'COMPUTER': 'MÁY TÍNH',
    'MOTOR': 'ĐỘNG CƠ', 'BREWERIES': 'BIA', 'BREWERY': 'BIA',
    'AUTO': 'Ô TÔ', 'AUTOMOTIVE': 'Ô TÔ',
    'TRANSPOWER': 'TRUYỀN TẢI ĐIỆN', 'MANUFACTURING': 'SẢN XUẤT',
    'TRADING': 'THƯƠNG MẠI', 'SERVICE': 'DỊCH VỤ', 'SOFTWARE': 'PHẦN MỀM',
    'NETWORK': 'MẠNG', 'DISTRIBUTION': 'PHÂN PHỐI',
    'ENGINEERING': 'KỸ THUẬT', 'PRECISION': 'CHÍNH XÁC',
    'STEEL': 'THÉP', 'PACKAGING': 'BAO BÌ', 'PLASTIC': 'NHỰA',
    'TEXTILE': 'DỆT MAY', 'GARMENT': 'MAY MẶC', 'FOOD': 'THỰC PHẨM',
}

STOP = {
    'COMPANY', 'LIMITED', 'LIABILITY', 'JOINT', 'STOCK', 'CO', 'LTD', 'INC',
    'CORP', 'CORPORATION', 'VIETNAM', 'VIET', 'NAM', 'BRANCH', 'OF', 'IN', 'AND',
    'THE', 'SAIGON', 'HANOI', 'HAIPHONG', 'DANANG', 'NEW',
}


def deacc(s):
    s = unicodedata.normalize('NFD', str(s))
    s = ''.join(c for c in s if unicodedata.category(c) != 'Mn')
    return s.replace('Đ', 'D').replace('đ', 'd')


def norm(s):
    s = deacc(s).upper()
    s = re.sub(r'\bCÔNG TY\b|\bTNHH\b|\bCỔ PHẦN\b|\bMTV\b', ' ', s)
    s = re.sub(r'\b(COMPANY|LIMITED|LIABILITY|JOINT|STOCK|CORP|CORPORATION)\b', ' ', s)
    s = re.sub(r'\bCO\b|\bLTD\b|\bINC\b', ' ', s)
    s = re.sub(r'[^A-Z0-9 ]', ' ', s)
    return re.sub(r'\s+', ' ', s).strip()


def tk(name):
    return [w for w in re.sub(r'[(),.\-&]', ' ', str(name).upper()).split() if w]


def brands_of(name):
    return [w for w in tk(name) if w not in STOP and w not in INDUSTRY and len(w) >= 3]


def inds_of(name):
    out = []
    for w in tk(name):
        if w in INDUSTRY and INDUSTRY[w] not in out:
            out.append(INDUSTRY[w])
    return out


def variants(name):
    """查询序列：行业意译优先（更精确），再退回品牌词。"""
    bs = brands_of(name)
    ins = inds_of(name)
    out = []
    if bs and ins:
        full = ' '.join(bs)
        for i in ins:
            out.append((f'ind+{i}', f'{i} {full}'))
            if len(bs) > 1 and len(bs[0]) >= 4:
                out.append((f'ind+{i}+b1', f'{i} {bs[0]}'))
    if len(bs) >= 2:
        out.append(('brand2', ' '.join(bs[:2])))
    if len(bs) >= 3:
        out.append(('brand3', ' '.join(bs[:3])))
    if bs and len(bs[0]) >= 6:
        out.append(('brand1', bs[0]))
    return out


def post(url, data, timeout=25):
    t0 = time.time()
    body = urllib.parse.urlencode(data).encode()
    req = urllib.request.Request(url, data=body, headers={
        'User-Agent': UA, 'Content-Type': 'application/x-www-form-urlencoded',
        'Accept-Language': 'vi,en'})
    with urllib.request.urlopen(req, timeout=timeout, context=ctx) as r:
        return r.read().decode('utf-8', 'ignore'), time.time() - t0


def strip_html(h):
    h = re.sub(r'<script[\s\S]*?</script>', ' ', h)
    h = re.sub(r'<style[\s\S]*?</style>', ' ', h)
    return re.sub(r'\s+', ' ', re.sub(r'<[^>]+>', ' ', h))


PAT = re.compile(
    r'(CÔNG TY[^:]{5,120}?)\s*Mã số thuế:\s*([\d-]*)\s*-?\s*'
    r'Đại diện pháp luật:\s*(.*?)\s*Địa chỉ:\s*(.{5,200}?)(?=CÔNG TY|Thành phố|Tỉnh|Có \d|$)'
)


def search(q):
    h, cost = post('https://www.tratencongty.com/', {'q': q})
    text = strip_html(h)
    m = re.search(r'Có (\d+) doanh nghiệp phù hợp', text)
    total = int(m.group(1)) if m else 0
    rows, seen = [], set()
    for mm in PAT.finditer(text):
        comp = mm.group(1).strip()
        rep = re.sub(r'\s*Địa$', '', mm.group(3).strip()).strip()
        if rep in ('', 'Địa', '-', '—'):
            rep = ''
        k = norm(comp)
        if k in seen:
            continue
        seen.add(k)
        rows.append({'company': comp, 'legal_rep': rep,
                     'address': mm.group(4).strip(),
                     'fake': bool(FAKE.search(comp))})
    return {'total': total, 'rows': rows, 'cost': round(cost, 2)}


def pick(name, rows):
    """按站点排序取第一条『品牌词确实出现在公司名里』的记录。"""
    bs = [deacc(b) for b in brands_of(name) if len(b) >= 3]
    if not bs:
        return None, None, 'no_brand'
    for rank, r in enumerate(rows, 1):
        if r['fake'] or not r['legal_rep']:
            continue
        hn = norm(r['company'])
        hset = set(hn.split())
        flat = hn.replace(' ', '')
        if any(b in hset or b in flat for b in bs):
            return r, rank, 'ok'
    return None, None, 'brand_filtered'


def main():
    accounts = json.load(open(IN, encoding='utf-8'))
    print('=' * 94)
    print('越南登记库 v5：行业意译 + 站点排序判定')
    print('时间:', datetime.now().strftime('%Y-%m-%d %H:%M:%S'))
    print('样本:', len(accounts))
    print('=' * 94)

    results = []
    t0 = time.time()

    for i, acc in enumerate(accounts, 1):
        name, found, used, rank = acc['name'], None, None, None
        for label, q in variants(name):
            try:
                r = search(q)
            except Exception:
                continue
            best, rk, why = pick(name, r['rows'])
            if best:
                found, used, rank = {**best, 'total': r['total']}, label, rk
                break
            time.sleep(0.45)

        if found:
            results.append({**acc, 'status': 'hit', 'variant': used, 'rank': rank,
                            'legal_rep': found['legal_rep'],
                            'matched_company': found['company'],
                            'address': found['address']})
            print(f"{i:>2}. ✔ 第{rank}条 {name[:36]:<36} → {found['legal_rep']:<22} [{used}]")
        else:
            results.append({**acc, 'status': 'no_hit'})
            print(f"{i:>2}. ✗ {name[:36]:<36}")
        time.sleep(0.4)

    cost = time.time() - t0
    n = len(results)
    hits = [r for r in results if r['status'] == 'hit']

    print('\n' + '=' * 94)
    print(f'命中 {len(hits)}/{n} = {len(hits) * 100 / n:.1f}%   耗时 {cost:.0f}s ({cost / n:.1f}s/家)')
    print('\n按通道排序位置分布：')
    for k, v in Counter(r['rank'] for r in hits).most_common():
        print(f'  第 {k} 条: {v} 家')
    print('\n按查询写法分布：')
    for k, v in Counter(r['variant'] for r in hits).most_common():
        print(f'  {k:<20} {v}')

    json.dump(results, open(OUT, 'w', encoding='utf-8'), ensure_ascii=False, indent=2)
    print(f'\n明细: {OUT}')


if __name__ == '__main__':
    main()
