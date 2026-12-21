# -*- coding: utf-8 -*-
"""
越南工商登记库命中率实测 v2

v1 的教训：41 家全部 0 命中。原因不是站点不行，是**查询词写法不对**。
海关数据给的是英文注册名（VIETNAM / COMPANY LIMITED / JOINT STOCK COMPANY），
越南登记库存的是越南语带调写法（VIỆT NAM / CÔNG TY TNHH / CÔNG TY CỔ PHẦN）。

v2 对每家公司做多写法尝试，统计每种写法的命中贡献。
只读，不写插件数据。
"""
import sys, io, ssl, json, time, re, urllib.parse, urllib.request, os
from datetime import datetime
from collections import Counter, defaultdict

sys.stdout = io.TextIOWrapper(sys.stdout.buffer, encoding='utf-8')
ctx = ssl.create_default_context(); ctx.check_hostname = False; ctx.verify_mode = ssl.CERT_NONE
UA = ('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 '
      '(KHTML, like Gecko) Chrome/120.0 Safari/537.36')

HERE = os.path.dirname(os.path.abspath(__file__))
IN = os.path.join(HERE, 'vn-accounts.json')
OUT = os.path.join(HERE, 'vn-registry-result-v2.json')

FAKE_SUBJECT = re.compile(r'NỘP HỘ|ĐƠN VỊ NỘP HỘ|NỘP HỘ THUẾ', re.I)

# ---------------------------------------------------------------- 英文→越南语改写
# 只做确定无歧义的替换。音译名字（如 SPRING PERMANENT）不做，交给品牌词策略。
EN2VI = [
    (r'\bVIETNAM\b', 'VIỆT NAM'),
    (r'\bJOINT STOCK COMPANY\b', 'CỔ PHẦN'),
    (r'\bLIMITED LIABILITY COMPANY\b', 'TNHH'),
    (r'\bCOMPANY LIMITED\b', 'TNHH'),
    (r'\bCO\.,?\s*LTD\.?\b', 'TNHH'),
    (r'\bLTD\.?\b', 'TNHH'),
    (r'\bCOMPANY\b', 'CÔNG TY'),
]

# 法律形式前缀，与品牌词组合时用
LEGAL_PREFIXES = ['CÔNG TY TNHH', 'CÔNG TY CỔ PHẦN']

STOPWORDS = {
    'COMPANY', 'LIMITED', 'LIABILITY', 'JOINT', 'STOCK', 'CO', 'LTD', 'INC',
    'CORP', 'CORPORATION', 'VIETNAM', 'VIET', 'NAM', 'BRANCH', 'OF', 'IN',
}


def to_vietnamese(name):
    """把英文注册名改写成越南语写法。"""
    s = str(name).upper()
    out = s
    for pat, rep in EN2VI:
        out = re.sub(pat, rep, out)
    # 去掉多余空格与括号残留
    out = re.sub(r'\s+', ' ', out).strip()
    # 若已有法律形式前缀，保持；否则补 CÔNG TY
    if not re.match(r'^CÔNG TY', out) and 'TNHH' not in out and 'CỔ PHẦN' not in out:
        out = 'CÔNG TY ' + out
    return out


def brand_tokens(name):
    """抽出可用于检索的品牌词：去掉法律形式与地名后的实词。"""
    s = str(name).upper()
    s = re.sub(r'[(),.]', ' ', s)
    words = [w for w in s.split() if w and w not in STOPWORDS]
    return words


def query_variants(name):
    """生成查询变体，从宽到窄。"""
    variants = []

    # 1. 原文
    variants.append(('original', name))

    # 2. 越南语改写
    vn = to_vietnamese(name)
    if vn.lower() != name.lower():
        variants.append(('vietnamese_form', vn))

    # 3. 越南语改写 + TNHH 变体（有些公司是 TNHH 有些是 CỔ PHẦN）
    base = re.sub(r'^(CÔNG TY\s+)?(TNHH|CỔ PHẦN)\s+', '', vn).strip()
    for pre in LEGAL_PREFIXES:
        cand = f'{pre} {base}'
        if cand not in [v[1] for v in variants]:
            variants.append((f'prefix:{pre}', cand))

    # 4. 品牌词前两段（去掉 CÔNG TY / TNHH 等）
    toks = brand_tokens(name)
    if len(toks) >= 2:
        variants.append(('brand2', ' '.join(toks[:2])))
    if len(toks) >= 1:
        variants.append(('brand1', toks[0]))

    return variants


def post(url, data, timeout=25):
    t0 = time.time()
    body = urllib.parse.urlencode(data).encode()
    req = urllib.request.Request(url, data=body, headers={
        'User-Agent': UA,
        'Content-Type': 'application/x-www-form-urlencoded',
        'Accept-Language': 'vi,en',
    })
    with urllib.request.urlopen(req, timeout=timeout, context=ctx) as r:
        return r.read().decode('utf-8', 'ignore'), time.time() - t0


def strip_html(h):
    h = re.sub(r'<script[\s\S]*?</script>', ' ', h)
    h = re.sub(r'<style[\s\S]*?</style>', ' ', h)
    return re.sub(r'\s+', ' ', re.sub(r'<[^>]+>', ' ', h))


def norm(s):
    """归一公司名用于比对。"""
    s = str(s or '').upper()
    # 越南语法律形式
    s = re.sub(r'\bCÔNG TY\b|\bTNHH\b|\bCỔ PHẦN\b|\bMTV\b|\bMỘT THÀNH VIÊN\b', ' ', s)
    # 英文法律形式
    s = re.sub(r'\b(COMPANY|LIMITED|LIABILITY|JOINT|STOCK|CORP|CORPORATION)\b', ' ', s)
    s = re.sub(r'\bCO\b|\bLTD\b|\bINC\b', ' ', s)
    # 越南语带调转无调，便于比对
    import unicodedata
    s = unicodedata.normalize('NFD', s)
    s = ''.join(c for c in s if unicodedata.category(c) != 'Mn')
    s = s.replace('Đ', 'D')
    s = re.sub(r'[^A-Z0-9 ]', ' ', s)
    return re.sub(r'\s+', ' ', s).strip()


def search(q):
    h, cost = post('https://www.tratencongty.com/', {'q': q})
    text = strip_html(h)
    total_m = re.search(r'Có (\d+) doanh nghiệp phù hợp', text)
    total = int(total_m.group(1)) if total_m else 0

    hits = []
    pat = re.compile(
        r'(CÔNG TY[^:]{5,120}?)\s*Mã số thuế:\s*([\d-]*)\s*-?\s*'
        r'Đại diện pháp luật:\s*([A-ZÀ-Ỹ][^\s]*(?:\s+[A-ZÀ-Ỹ][^\s]*){0,4}?)\s*'
        r'Địa chỉ:\s*(.{5,200}?)(?=CÔNG TY|Thành phố|Tỉnh|Có \d|$)'
    )
    for m in pat.finditer(text):
        comp = m.group(1).strip()
        rep = m.group(3).strip()
        # 姓名清理：去掉被吞进来的「Địa」
        rep = re.sub(r'\s+Địa$', '', rep).strip()
        hits.append({
            'company': comp,
            'legal_rep': rep,
            'address': m.group(4).strip(),
            'fake_subject': bool(FAKE_SUBJECT.search(comp)),
        })
    return {'total': total, 'hits': hits, 'cost': round(cost, 2)}


def judge(query_name, hits):
    """判断结果里哪条是目标公司。"""
    if not hits:
        return None, 'no_hits'
    qn = norm(query_name)
    scored = []
    for h in hits:
        hn = norm(h['company'])
        if not hn or not qn:
            continue
        if hn == qn:
            scored.append((100, h))
        elif qn in hn or hn in qn:
            scored.append((70, h))
        else:
            # 词重叠率
            a, b = set(qn.split()), set(hn.split())
            if not a or not b:
                continue
            overlap = len(a & b) / max(len(a), len(b))
            if overlap >= 0.5:
                scored.append((int(overlap * 60), h))
    if not scored:
        return None, 'no_match'
    scored.sort(key=lambda x: -x[0])
    top_score = scored[0][0]
    ties = [h for s, h in scored if s == top_score]
    if len(ties) > 1:
        return None, f'ambiguous({len(ties)})'
    return scored[0][1], f'score{top_score}'


def main():
    accounts = json.load(open(IN, encoding='utf-8'))
    print('=' * 92)
    print('越南工商登记库命中率实测 v2（多写法尝试）')
    print('时间:', datetime.now().strftime('%Y-%m-%d %H:%M:%S'))
    print('样本:', len(accounts), '个越南账户')
    print('=' * 92)

    results = []
    variant_win = Counter()
    t_all = time.time()

    for i, acc in enumerate(accounts, 1):
        name = acc['name']
        variants = query_variants(name)
        found = None
        used_variant = None
        tried = []

        for label, q in variants:
            if not q or len(q) < 3:
                continue
            try:
                r = search(q)
            except Exception as e:
                tried.append(f'{label}:ERR')
                continue
            tried.append(f'{label}:{r["total"]}')
            best, how = judge(name, r['hits'])
            if best:
                found = {**best, 'total': r['total'], 'cost': r['cost'], 'how': how}
                used_variant = label
                break
            time.sleep(0.6)

        if found and not found['fake_subject']:
            results.append({
                **acc,
                'status': 'hit',
                'variant': used_variant,
                'legal_rep': found['legal_rep'],
                'matched_company': found['company'],
                'address': found['address'],
                'total': found['total'],
                'how': found['how'],
            })
            variant_win[used_variant] += 1
            print(f"{i:>2}. ✔ {name[:40]:<40} → {found['legal_rep']:<20} [{used_variant}]")
        elif found and found['fake_subject']:
            results.append({**acc, 'status': 'fake_subject', 'variant': used_variant})
            print(f"{i:>2}. ⚠ {name[:40]:<40} → 代缴主体")
        else:
            results.append({**acc, 'status': 'no_hit', 'tried': tried})
            print(f"{i:>2}. ✗ {name[:40]:<40} → 全部写法未命中")

        time.sleep(0.5)

    total_cost = time.time() - t_all

    print('\n' + '=' * 92)
    print('汇总')
    print('=' * 92)
    n = len(results)
    status = Counter(r['status'] for r in results)
    hits = status.get('hit', 0)
    for k, v in status.most_common():
        print(f'  {k:<14} {v:>3}  ({v * 100 / n:.1f}%)')
    print(f'\n拿到法定代表人: {hits}/{n} = {hits * 100 / n:.1f}%')
    print(f'总耗时: {total_cost:.0f}s，平均 {total_cost / n:.1f}s/家')
    print(f'\n命中的写法分布:')
    for k, v in variant_win.most_common():
        print(f'  {k:<24} {v}')

    json.dump(results, open(OUT, 'w', encoding='utf-8'), ensure_ascii=False, indent=2)
    print(f'\n明细: {OUT}')


if __name__ == '__main__':
    main()
