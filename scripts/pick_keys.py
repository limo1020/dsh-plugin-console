#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""按「裸 key 名」在两个扁平表里定位配置项：schema 路径/类型/默认值 + 当前配置值。

用法:
  python -X utf8 pick_keys.py <schema_flat.tsv> <cfg_flat.tsv> <names.txt> <out.tsv>

同名 key 可能在多个分组里出现（schema 分组 + 顶层 legacy），全部列出。
"""
from __future__ import annotations

import sys


def load(path: str) -> list[list[str]]:
    rows: list[list[str]] = []
    with open(path, "r", encoding="utf-8-sig") as fh:
        for line in fh:
            line = line.rstrip("\n")
            if not line:
                continue
            rows.append(line.split("\t"))
    return rows


def main() -> int:
    schema_path, cfg_path, names_path, out_path = sys.argv[1:5]
    schema_rows = load(schema_path)
    cfg_rows = load(cfg_path)

    names: list[str] = []
    with open(names_path, "r", encoding="utf-8-sig") as fh:
        for line in fh:
            line = line.strip()
            if not line or line.startswith("#"):
                continue
            names.append(line)

    # 建索引: 末段名 -> [(完整路径, 行)]
    def index(rows: list[list[str]]) -> dict[str, list[list[str]]]:
        idx: dict[str, list[list[str]]] = {}
        for row in rows:
            if not row:
                continue
            key = row[0]
            idx.setdefault(key.split(".")[-1], []).append(row)
        return idx

    sidx = index(schema_rows)
    cidx = index(cfg_rows)

    out_lines = ["name\tschema_paths\ttype\tdefault\tcfg_paths\tcurrent\tstatus"]
    for name in names:
        s_hits = sidx.get(name, [])
        c_hits = cidx.get(name, [])
        status = "ok"
        if not s_hits and not c_hits:
            status = "NOT_FOUND"
        elif len(s_hits) > 1:
            status = "SCHEMA_DUP"

        types = sorted({r[1] for r in s_hits if len(r) > 1})
        defaults = sorted({r[2] for r in s_hits if len(r) > 2})
        currents = sorted({r[2] for r in c_hits if len(r) > 2})

        out_lines.append(
            "\t".join(
                [
                    name,
                    "|".join(r[0] for r in s_hits) or "-",
                    ",".join(types) or "-",
                    ",".join(defaults) or "-",
                    "|".join(r[0] for r in c_hits) or "-",
                    ",".join(currents) or "-",
                    status,
                ]
            )
        )

    with open(out_path, "w", encoding="utf-8", newline="\n") as fh:
        fh.write("\n".join(out_lines) + "\n")

    missing = [ln.split("\t")[0] for ln in out_lines[1:] if ln.endswith("NOT_FOUND")]
    print("\n".join(out_lines))
    print(f"\n[out] {out_path}  共 {len(names)} 个候选，NOT_FOUND {len(missing)}: {missing}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
