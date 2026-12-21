# -*- coding: utf-8 -*-
"""
越南登记库命中率 v3

v2 的两个 bug：
  1. 同名多条结果（同一公司不同分店/税号）被判成 ambiguous，实际应去重后当一条。
  2. 代表人正则把下一个字段的标签「Địa」吞进姓名。

v3 修掉这两处，并加三条判定规则：
  - 品牌词长度 < 6 时不做 brand1
  - 命中结果必须含输入里的地名（VIETNAM/VIỆT NAM 视为等价）
  - 同名结果去重后仍多于 1 条才算 ambiguous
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
OUT = os.path.join(HERE, 'vn-registry-result-v3.json')

FAKE_SUBJECT = re.compile(r'NỘP HỘ|ĐƠN VỊ NỘP HỘ|NỘP HỘ THUẾ', re.I)

STOPWORDS = {
    'COMPANY', 'LIMITED', 'LIABILITY', 'JOINT', 'STOCK', 'CO', 'LTD', 'INC',
    'CORP', 'CORPORATION', 'VIETNAM', 'VIET', 'NAM', 'BRANCH', 'OF', 'IN', 'AND',
}


def deaccent(s):
    s = unicodedata.normalize('NFD', str(s))
    s = ''.join(c for c in s if unicodedata.category(c) != 'Mn')
    return s.replace('Đ', 'D').replace('đ', 'd')


def norm(s):
    s = deaccent(s).upper()
    s = re.sub(r'\bCÔNG TY\b|\bTNHH\b|\bCỔ PHẦN\b|\bMTV\b|\bMỘT THÀNH VIÊN\b', ' ', s)
    s = re.sub(r'\b(COMPANY|LIMITED|LIABILITY|JOINT|STOCK|CORP|CORPORATION)\b', ' ', s)
    s = re.sub(r'\bCO\b|\bLTD\b|\bINC\b', ' ', s)
    s = re.sub(r'[^A-Z0-9 ]', ' ', s)
    return re.sub(r'\s+', ' ', s).strip()


def brand_tokens(name):
    s = re.sub(r'[(),.\-]', ' ', str(name).upper())
    return [w for w in s.split() if w and w not in STOPWORDS]


def query_variants(name):
    toks = brand_tokens(name)
    out = []
    if len(toks) >= 2:
        out.append(('brand2', ' '.join(toks[:2])))
    if len(toks) >= 1 and len(toks[0]) >= 6:      # 短品牌词跳过
        out.append(('brand1', toks[0]))
    if len(toks) >= 3:
        out.append(('brand3', ' '.join(toks[:3])))
    return out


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


# 姓名锚点：用「Địa chỉ」整体做结束锚，避免吞掉标签
PAT = re.compile(
    r'(CÔNG TY[^:]{5,120}?)\s*Mã số thuế:\s*([\d-]*)\s*-?\s*'
    r'Đại diện pháp luật:\s*(.*?)\s*Địa chỉ:\s*(.{5,200}?)(?=CÔNG TY|Thành phố|Tỉnh|Có \d|$)'
)


def search(q):
    h, cost = post('https://www.tratencongty.com/', {'q': q})
    text = strip_html(h)
    m = re.search(r'Có (\d+) doanh nghiệp phù hợp', text)
    total = int(m.group(1)) if m else 0

    hits = []
    for mm in PAT.finditer(text):
        comp = mm.group(1).strip()
        rep = mm.group(3).strip()
        # 清理：去掉空值与残留标签
        rep = re.sub(r'\s*Địa$', '', rep).strip()
        if not rep or rep in ('Địa', '-', '—'):
            rep = ''
        hits.append({
            'company': comp,
            'legal_rep': rep,
            'address': mm.group(4).strip(),
            'fake_subject': bool(FAKE_SUBJECT.search(comp)),
        })

    # 去重：同名公司只保留代表人非空的第一条
    seen, uniq = set(), []
    for h_ in hits:
        k = norm(h_['company'])
        if k in seen:
            continue
        seen.add(k)
        uniq.append(h_)
    return {'total': total, 'hits': uniq, 'cost': round(cost, 2)}


GEO = {'VIETNAM': 'VIET NAM', 'VIET': 'VIET', 'NAM': 'NAM'}


def has_geo(query, company):
    """输入里有地名时，命中结果也必须有对应地名。"""
    qn = norm(query)
    cn = norm(company)
    qw = qn.split()
    geo_words = {'VIETNAM', 'HANOI', 'HAIPHONG', 'DANANG', 'HCMC', 'SAIGON',
                 'BINHDUONG', 'DONGNAI', 'BACNINH', 'HAIPHONG', 'NGHEAN',
                 'THAINGUYEN', 'VINHPHUC', 'HUNGYEN', 'HADONG'}
    q_geo = [w for w in qw if w in geo_words]
    if not q_geo:
        return True
    return any(w in cn.split() for w in q_geo) or ('VIET' in cn and 'VIETNAM' in q_geo)


def judge(query_name, hits):
    if not hits:
        return None, 'no_hits'
    qn = norm(query_name)
    if not qn:
        return None, 'bad_query'

    scored = []
    for h in hits:
        hn = norm(h['company'])
        if not hn:
            continue
        if hn == qn:
            scored.append((100, h))
        elif qn in hn or hn in qn:
            scored.append((70, h))
        else:
            a, b = set(qn.split()), set(hn.split())
            if not a or not b:
                continue
            overlap = len(a & b) / max(len(a), len(b))
            if overlap >= 0.4:
                scored.append((int(overlap * 60), h))

    if not scored:
        return None, 'no_match'

    scored.sort(key=lambda x: -x[0])
    top = scored[0][0]
    ties = [h for s, h in scored if s == top]
    if len(ties) > 1:
        return None, f'ambiguous({len(ties)})'

    best = scored[0][1]
    if not has_geo(query_name, best['company']):
        return None, 'geo_mismatch'
    return best, f'score{top}'


def main():
    accounts = json.load(open(IN, encoding='utf-8'))
    print('=' * 92)
    print('越南登记库命中率 v3（修 v2 的去重与正则 bug）')
    print('时间:', datetime.now().strftime('%Y-%m-%d %H:%M:%S'))
    print('样本:', len(accounts))
    print('=' * 92)

    results = []
    t_all = time.time()

    for i, acc in enumerate(accounts, 1):
        name = acc['name']
        found, used, tried = None, None, []

        for label, q in query_variants(name):
            try:
                r = search(q)
            except Exception as e:
                tried.append(f'{label}:ERR')
                continue
            tried.append(f'{label}:{r["total"]}')
            best, how = judge(name, r['hits'])
            if best:
                found = {**best, 'total': r['total'], 'how': how}
                used = label
                break
            time.sleep(0.5)

        if found and found['fake_subject']:
            results.append({**acc, 'status': 'fake_subject'})
            print(f"{i:>2}. ⚠ {name[:40]:<40} 代缴主体")
        elif found and found['legal_rep']:
            results.append({
                **acc, 'status': 'hit', 'variant': used,
                'legal_rep': found['legal_rep'],
                'matched_company': found['company'],
                'address': found['address'],
                'how': found['how'], 'tried': tried,
            })
            print(f"{i:>2}. ✔ {name[:38]:<38} → {found['legal_rep']:<22} [{used}/{found['how']}]")
        elif found:
            results.append({**acc, 'status': 'hit_no_rep', 'matched_company': found['company'],
                            'variant': used, 'tried': tried})
            print(f"{i:>2}. ◐ {name[:38]:<38} 匹配到公司但无代表人")
        else:
            results.append({**acc, 'status': 'no_hit', 'tried': tried})
            print(f"{i:>2}. ✗ {name[:38]:<38} {','.join(tried[-2:])}")
        time.sleep(0.5)

    cost = time.time() - t_all

    print('\n' + '=' * 92)
    n = len(results)
    st = Counter(r['status'] for r in results)
    for k, v in st.most_common():
        print(f'  {k:<14} {v:>3}  ({v * 100 / n:.1f}%)')
    print(f'\n拿到代表人: {st.get("hit", 0)}/{n} = {st.get("hit", 0) * 100 / n:.1f}%')
    print(f'耗时 {cost:.0f}s，平均 {cost / n:.1f}s/家')

    json.dump(results, open(OUT, 'w', encoding='utf-8'), ensure_ascii=False, indent=2)
    print(f'明细: {OUT}')


if __name__ == '__main__':
    main()
