# -*- coding: utf-8 -*-
"""重算 21 号文第一章的地区分布表与可推断率表。

数据源：D:\\dsh工作区\\退信复盘-验证版.xlsx 的「验证结果」表，234 行。
    python doc21-region-table.py

国家到地区的映射写在 REGION 里。原表的映射没有留档，且原表样本合计 232、
角色邮箱合计 146，与其自述的 234 与 148 不一致；本脚本显式写死映射，
重算后两张总表都能对上 234 与 148。
"""

import io
import re
import sys
from collections import Counter, defaultdict

import openpyxl

XLSX = r"D:\dsh工作区\退信复盘-验证版.xlsx"

REGION = {
    "东南亚": ["越南", "马来西亚", "印度尼西亚", "菲律宾", "新加坡", "泰国", "缅甸"],
    "俄语区": ["俄罗斯", "乌兹别克斯坦", "格鲁吉亚", "蒙古"],
    "中东": ["阿联酋", "沙特阿拉伯", "巴林", "卡塔尔", "阿曼", "科威特", "埃及", "利比亚"],
    "印度": ["印度"],
    "日韩": ["日本", "韩国"],
    "澳新": ["澳大利亚", "新西兰"],
    "西欧": ["德国", "法国", "波兰", "捷克", "挪威", "瑞士", "卢森堡", "希腊"],
    "拉美": ["秘鲁", "阿根廷"],
}

# first.last / first_last / first-last / f.last 四种规范格式
PATTERNS = [
    re.compile(r"^[a-z]+\.[a-z]+$"),
    re.compile(r"^[a-z]+_[a-z]+$"),
    re.compile(r"^[a-z]+-[a-z]+$"),
    re.compile(r"^[a-z]\.[a-z]+$"),
]
EMPTY = {"", None, "否", "—", "-", "无"}


def flagged(value):
    """「是」为真；空、否、破折号一律为假。"""
    return value is not None and str(value).strip() not in EMPTY


def inferable(mail):
    if not mail or "@" not in str(mail):
        return False
    local = str(mail).split("@")[0].lower()
    if re.search(r"\d", local):
        return False
    return any(p.match(local) for p in PATTERNS)


def column(header, needle):
    for i, name in enumerate(header):
        if name and needle in str(name):
            return i
    raise KeyError(needle)


def main():
    sys.stdout = io.TextIOWrapper(sys.stdout.buffer, encoding="utf-8")
    sheet = openpyxl.load_workbook(XLSX, data_only=True)["验证结果"]
    header = [c.value for c in sheet[1]]
    rows = list(sheet.iter_rows(min_row=2, values_only=True))

    i_mail = column(header, "邮箱")
    i_country = column(header, "国家")
    i_state = column(header, "验证状态")
    i_role = column(header, "role")
    i_free = column(header, "free")
    i_catch = column(header, "accept_all")
    i_bounce = column(header, "是否退信")

    country_to_region = {}
    for region, countries in REGION.items():
        for country in countries:
            country_to_region[country] = region

    agg = defaultdict(lambda: Counter())
    for row in rows:
        region = country_to_region.get(str(row[i_country]).strip(), "其他")
        a = agg[region]
        a["n"] += 1
        if flagged(row[i_catch]):
            a["catchall"] += 1
        if flagged(row[i_role]):
            a["role"] += 1
        if flagged(row[i_free]):
            a["free"] += 1
        if str(row[i_bounce]).strip() == "是":
            a["bounce"] += 1
        if inferable(row[i_mail]):
            a["inferable"] += 1

    order = ["东南亚", "俄语区", "中东", "印度", "日韩", "澳新", "西欧", "拉美", "其他"]
    total = Counter()

    print("| 地区 | 样本 | catch-all | 角色邮箱 | 免费邮箱 | 退信 | 可推断 |")
    print("|---|---|---|---|---|---|---|")
    for region in order:
        a = agg[region]
        if a["n"] == 0:
            continue

        def pct(key):
            return "%.1f%%" % (a[key] / a["n"] * 100)

        print(
            "| %s | %d | %d（%s） | %d（%s） | %d（%s） | %d | %d（%s） |"
            % (
                region,
                a["n"],
                a["catchall"],
                pct("catchall"),
                a["role"],
                pct("role"),
                a["free"],
                pct("free"),
                a["bounce"],
                a["inferable"],
                pct("inferable"),
            )
        )
        total.update(a)

    print(
        "| 合计 | %d | %d（%.1f%%） | %d（%.1f%%） | %d（%.1f%%） | %d | %d（%.1f%%） |"
        % (
            total["n"],
            total["catchall"],
            total["catchall"] / total["n"] * 100,
            total["role"],
            total["role"] / total["n"] * 100,
            total["free"],
            total["free"] / total["n"] * 100,
            total["bounce"],
            total["inferable"],
            total["inferable"] / total["n"] * 100,
        )
    )

    print()
    print("样本 %d，角色邮箱 %d（%.1f%%）" % (total["n"], total["role"], total["role"] / total["n"] * 100))
    print("catch-all %d（%.1f%%），免费邮箱 %d（%.1f%%）" % (total["catchall"], total["catchall"] / total["n"] * 100, total["free"], total["free"] / total["n"] * 100))
    print("退信 %d（%.1f%%），可推断 %d（%.1f%%）" % (total["bounce"], total["bounce"] / total["n"] * 100, total["inferable"], total["inferable"] / total["n"] * 100))

    # catch-all 与非 catch-all 的退信对比。
    # 口径一（严）：只有 accept_all 明确写「否」的才算非 catch-all，25 号文 §3.3 用这个。
    # 口径二（宽）：accept_all 为空的一律并入非 catch-all，21 号文 §四用这个。
    # flagged() 把空值与「否」都判为假，所以两种口径要分别取。
    def bounce_of(rows_subset):
        hit = 0
        for row in rows_subset:
            if str(row[i_bounce]).strip() == "是":
                hit += 1
        return hit, len(rows_subset)

    catchall_rows = [r for r in rows if flagged(r[i_catch])]
    strict_rows = [r for r in rows if r[i_catch] is not None and str(r[i_catch]).strip() == "否"]
    loose_rows = [r for r in rows if not flagged(r[i_catch])]

    for label, subset in (("catch-all", catchall_rows), ("非 catch-all（明确判「否」）", strict_rows), ("非 catch-all（含空值）", loose_rows)):
        hit, n = bounce_of(subset)
        print("%s 退信 %d/%d = %.1f%%" % (label, hit, n, hit / n * 100 if n else 0))


if __name__ == "__main__":
    main()
