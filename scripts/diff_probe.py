#!/usr/bin/env python
# -*- coding: utf-8 -*-
"""把 schema 默认值与当前 config 值对齐成一张表，方便挑出可改项。

用法:
  diff_probe.py <schema_flat.tsv> <cfg_flat.tsv> <out.tsv>      生成全量对照表
  diff_probe.py group <out.tsv> <prefix,kw>                     打印某分组/关键词的对照行
  diff_probe.py bools <out.tsv>                                 打印所有 bool 项（default vs current）
"""
import sys


def load_schema(path):
    rows = {}
    for line in open(path, encoding="utf-8"):
        parts = line.rstrip("\n").split("\t")
        if len(parts) < 4:
            parts += [""] * (4 - len(parts))
        key, typ, default, desc = parts[0], parts[1], parts[2], "\t".join(parts[3:])
        rows[key] = (typ, default, desc)
    return rows


def load_cfg(path):
    rows = {}
    for line in open(path, encoding="utf-8"):
        if not line.strip():
            continue
        parts = line.rstrip("\n").split("\t")
        if len(parts) < 2:
            continue
        key = parts[0]
        typ = parts[1]
        val = "\t".join(parts[2:]) if len(parts) > 2 else ""
        rows[key] = (typ, val)
    return rows


def norm(v):
    if v in ("True", "true"):
        return "true"
    if v in ("False", "false"):
        return "false"
    if v == "<empty>":
        return ""
    return v


def main():
    mode = sys.argv[1]
    if mode == "group":
        rows = [l.rstrip("\n").split("\t") for l in open(sys.argv[2], encoding="utf-8")]
        kws = [k.strip().lower() for k in sys.argv[3].split(",") if k.strip()]
        out = [r for r in rows if any(k in r[0].lower() or (len(r) > 7 and k in r[7].lower()) for k in kws)]
        print(f"# {len(out)} rows")
        for r in out:
            print("\t".join(r))
        return
    if mode == "brief":
        rows = [l.rstrip("\n").split("\t") for l in open(sys.argv[2], encoding="utf-8")]
        kws = [k.strip().lower() for k in sys.argv[3].split(",") if k.strip()]
        out = [r for r in rows if any(k in r[0].lower() for k in kws)]
        print(f"# {len(out)} rows (brief)")
        for r in out:
            print(f"{r[0]} = {r[3]}")
        return
    if mode == "offs":
        rows = [l.rstrip("\n").split("\t") for l in open(sys.argv[2], encoding="utf-8")]
        kws = [k.strip().lower() for k in sys.argv[3].split(",") if k.strip()]
        out = [r for r in rows
               if len(r) > 4 and r[1] == "bool" and r[3].lower() == "false"
               and any(r[0].lower().startswith(k) or k in r[0].lower() for k in kws)]
        print(f"# {len(out)} 关闭中的 bool 项")
        for r in out:
            print("\t".join(r))
        return
    if mode == "bools":
        rows = [l.rstrip("\n").split("\t") for l in open(sys.argv[2], encoding="utf-8")]
        out = [r for r in rows if r[1] == "bool" and r[5] != "same"]
        print(f"# {len(out)} bool rows where current != default")
        for r in out:
            print("\t".join(r))
        return

    schema = load_schema(sys.argv[1])
    cfg = load_cfg(sys.argv[2])
    out_path = sys.argv[3]
    n = 0
    with open(out_path, "w", encoding="utf-8") as f:
        f.write("path\ttype\tdefault\tcurrent\tsame\tdesc\n")
        for key, (typ, default, desc) in schema.items():
            if key not in cfg:
                cur = "<MISSING>"
                same = "absent"
            else:
                cur = cfg[key][1]
                same = "same" if norm(cur) == norm(default) else "CHANGED"
            f.write(f"{key}\t{typ}\t{norm(default)}\t{cur}\t{same}\t{desc}\n")
            n += 1
        only_cfg = [k for k in cfg if k not in schema]
        for k in only_cfg:
            f.write(f"{k}\t{cfg[k][0]}\t<no-schema>\t{cfg[k][1]}\tonly-in-cfg\t\n")
    print(f"{n} schema rows + {len(only_cfg)} cfg-only rows -> {out_path}")


if __name__ == "__main__":
    main()
