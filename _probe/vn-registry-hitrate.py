# -*- coding: utf-8 -*-
"""
越南工商登记库命中率实测

输入：_probe/vn-accounts.json（从插件 B00003 导出的越南账户）
做法：拿公司全名去 tratencongty.com 查法定代表人
输出：每家的命中情况、耗时、失败原因，以及汇总统计

只读，不写插件数据。
"""
import sys, io, ssl, json, time, re, urllib.parse, urllib.request, os
from datetime import datetime
from collections import Counter

sys.stdout = io.TextIOWrapper(sys.stdout.buffer, encoding='utf-8')
ctx = ssl.create_default_context(); ctx.check_hostname = False; ctx.verify_mode = ssl.CERT_NONE
UA = ('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 '
      '(KHTML, like Gecko) Chrome/120.0 Safari/537.36')

HERE = os.path.dirname(os.path.abspath(__file__))
IN = os.path.join(HERE, 'vn-accounts.json')
OUT = os.path.join(HERE, 'vn-registry-result.json')

# 代缴主体，代表人不是老板
FAKE_SUBJECT = re.compile(r'NỘP HỘ|ĐƠN VỊ NỘP HỘ|NỘP HỘ THUẾ', re.I)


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
    """归一公司名用于比对：去法律后缀、去标点、压空格。"""
    s = str(s or '').upper()
    s = re.sub(r'\b(COMPANY|LIMITED|LIABILITY|JOINT|STOCK|CORP|CORPORATION|CO\.?,?\s*LTD\.?|LTD\.?|INC\.?)\b', ' ', s)
    s = re.sub(r'[^A-Z0-9 ]', ' ', s)
    return re.sub(r'\s+', ' ', s).strip()


def search(name):
    """查一家公司，返回结构化结果。"""
    h, cost = post('https://www.tratencongty.com/', {'q': name})
    text = strip_html(h)

    total_m = re.search(r'Có (\d+) doanh nghiệp phù hợp', text)
    total = int(total_m.group(1)) if total_m else 0

    hits = []
    # 每条：公司名 ... Đại diện pháp luật: X ... Địa chỉ: Y
    pat = re.compile(
        r'(CÔNG TY[^:]{5,120}?)\s*Mã số thuế:\s*([\d-]*)\s*-?\s*'
        r'Đại diện pháp luật:\s*([^\s]+(?:\s+[^\s]+){0,4}?)\s*'
        r'Địa chỉ:\s*(.{5,200}?)(?=CÔNG TY|Thành phố|Tỉnh|Có \d|$)'
    )
    for m in pat.finditer(text):
        comp = m.group(1).strip()
        rep = m.group(3).strip()
        addr = m.group(4).strip()
        hits.append({
            'company': comp,
            'legal_rep': rep,
            'address': addr,
            'fake_subject': bool(FAKE_SUBJECT.search(comp)),
        })
    return {'total': total, 'hits': hits, 'cost': round(cost, 2)}


def pick_best(query, hits):
    """从多条结果里挑最可能的那条。"""
    if not hits:
        return None, 'no_hits'
    qn = norm(query)
    # 1. 归一后完全相等
    exact = [h for h in hits if norm(h['company']) == qn]
    if len(exact) == 1:
        return exact[0], 'exact'
    # 2. 归一后一方包含另一方
    contain = [h for h in hits if qn and (qn in norm(h['company']) or norm(h['company']) in qn)]
    if len(contain) == 1:
        return contain[0], 'contains'
    if len(exact) > 1:
        return None, f'ambiguous({len(exact)})'
    if len(contain) > 1:
        return None, f'ambiguous({len(contain)})'
    if len(hits) == 1:
        return hits[0], 'single'
    return None, f'ambiguous({len(hits)})'


def main():
    accounts = json.load(open(IN, encoding='utf-8'))
    print('=' * 90)
    print('越南工商登记库命中率实测')
    print('时间:', datetime.now().strftime('%Y-%m-%d %H:%M:%S'))
    print('样本:', len(accounts), '个越南账户')
    print('=' * 90)

    results = []
    t_all = time.time()

    for i, acc in enumerate(accounts, 1):
        name = acc['name']
        try:
            r = search(name)
        except Exception as e:
            results.append({**acc, 'status': 'error', 'error': f'{type(e).__name__}: {str(e)[:60]}'})
            print(f"{i:>2}. ✗ {name[:56]:<56} 请求失败")
            time.sleep(1)
            continue

        best, how = pick_best(name, r['hits'])
        if best and not best['fake_subject']:
            results.append({
                **acc,
                'status': 'hit',
                'how': how,
                'legal_rep': best['legal_rep'],
                'matched_company': best['company'],
                'address': best['address'],
                'total': r['total'],
                'cost': r['cost'],
            })
            print(f"{i:>2}. ✔ {name[:44]:<44} → {best['legal_rep']:<22} [{how}] 总{r['total']}")
        elif best and best['fake_subject']:
            results.append({**acc, 'status': 'fake_subject', 'matched_company': best['company'], 'total': r['total']})
            print(f"{i:>2}. ⚠ {name[:44]:<44} → 代缴主体，跳过")
        else:
            results.append({**acc, 'status': how, 'total': r['total'], 'cost': r['cost']})
            print(f"{i:>2}. ✗ {name[:44]:<44} → {how} 总{r['total']}")
        time.sleep(0.8)

    total_cost = time.time() - t_all

    # ---------------- 汇总
    print('\n' + '=' * 90)
    print('汇总')
    print('=' * 90)

    status = Counter(r['status'] for r in results)
    n = len(results)
    hits = status.get('hit', 0)
    print(f'样本 {n} 个')
    for k, v in status.most_common():
        print(f'  {k:<16} {v:>3}  ({v * 100 / n:.1f}%)')
    print(f'\n拿到法定代表人的比例: {hits}/{n} = {hits * 100 / n:.1f}%')
    print(f'总耗时: {total_cost:.0f} 秒，平均 {total_cost / n:.1f} 秒/家')

    # 代表性样本
    hit_rows = [r for r in results if r['status'] == 'hit']
    if hit_rows:
        print(f'\n成功样本（前 10）：')
        for r in hit_rows[:10]:
            print(f"  {r['name'][:44]:<44} {r['legal_rep']}")

    json.dump(results, open(OUT, 'w', encoding='utf-8'), ensure_ascii=False, indent=2)
    print(f'\n明细已写入: {OUT}')

    # ---------------- 按名称类型再切一刀
    print('\n' + '=' * 90)
    print('按公司名类型看命中率')
    print('=' * 90)

    def kind(name):
        u = name.upper()
        if re.search(r'\b(COMPANY|LIMITED|LIABILITY|JOINT|STOCK|CO\.?,?\s*LTD|LTD\.?)', u):
            return '英文/合资'
        if re.search(r'[À-Ỹ]', name):
            return '越南语'
        return '其他'

    by_kind = {}
    for r in results:
        k = kind(r['name'])
        b = by_kind.setdefault(k, [0, 0])
        b[0] += 1
        if r['status'] == 'hit':
            b[1] += 1
    for k, (tot, hit) in sorted(by_kind.items()):
        print(f'  {k:<10} {hit}/{tot} = {hit * 100 / tot:.0f}%')


if __name__ == '__main__':
    main()
