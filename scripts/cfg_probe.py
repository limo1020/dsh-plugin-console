#!/usr/bin/env python
# -*- coding: utf-8 -*-
"""AstrBot 插件配置探查：把 config JSON 扁平化，方便 grep / diff。

用法（用 D:\\Dowloads\\AstrBot\\backend\\python\\python.exe -X utf8 运行）:
  cfg_probe.py dump  <config.json> <out.txt>            全量扁平 TSV: path<TAB>type<TAB>value
  cfg_probe.py show  <config.json> <kw1,kw2>            按关键词过滤 path
  cfg_probe.py set   <config.json> <path=jsonvalue,...> 按 path 写值(点分路径, value 走 json.loads)
  cfg_probe.py unset <config.json> <path1,path2>        删除指定 path（清理 legacy 项用）
"""
import json
import sys


def flat(obj, prefix=""):
    if isinstance(obj, dict):
        for k, v in obj.items():
            yield from flat(v, f"{prefix}.{k}" if prefix else str(k))
    elif isinstance(obj, list):
        yield prefix, "list", json.dumps(obj, ensure_ascii=False)
    else:
        if isinstance(obj, bool):
            t = "bool"
        elif isinstance(obj, (int, float)):
            t = "num"
        elif obj is None:
            t = "null"
        else:
            t = "str"
        yield prefix, t, obj


def load_cfg(path):
    """读 JSON；返回 (cfg, had_bom)。兼容 AstrBot 写出的 UTF-8 BOM。"""
    with open(path, "rb") as f:
        raw = f.read()
    had_bom = raw.startswith(b"\xef\xbb\xbf")
    return json.loads(raw.decode("utf-8-sig")), had_bom


def save_cfg(path, cfg, had_bom, indent=4):
    text = json.dumps(cfg, ensure_ascii=False, indent=indent)
    data = text.encode("utf-8")
    if had_bom:
        data = b"\xef\xbb\xbf" + data
    with open(path, "wb") as f:
        f.write(data)


def main():
    mode = sys.argv[1]
    path = sys.argv[2]
    cfg, had_bom = load_cfg(path)
    if mode == "dump":
        out = sys.argv[3]
        with open(out, "w", encoding="utf-8") as f:
            for p, t, v in flat(cfg):
                f.write(f"{p}\t{t}\t{'<empty>' if v == '' else v}\n")
        print(f"dumped {sum(1 for _ in open(out, encoding='utf-8'))} rows -> {out}")
    elif mode == "show":
        kws = [k.strip().lower() for k in sys.argv[3].split(",") if k.strip()]
        rows = [(p, t, v) for p, t, v in flat(cfg) if any(k in p.lower() for k in kws)]
        print(f"# {len(rows)} rows for {kws}")
        for p, t, v in rows:
            print(f"{p}\t{t}\t{'<empty>' if v == '' else v}")
    elif mode == "set":
        for item in sys.argv[3].split("|||"):
            key, val = item.split("=", 1)
            keys = key.split(".")
            node = cfg
            for k in keys[:-1]:
                node = node.setdefault(k, {})
            node[keys[-1]] = json.loads(val)
            print(f"set {key} = {val}")
        save_cfg(path, cfg, had_bom)
        print("written")
    elif mode == "unset":
        for key in sys.argv[3].split(","):
            keys = key.split(".")
            node = cfg
            ok = True
            for k in keys[:-1]:
                if not isinstance(node, dict) or k not in node:
                    ok = False
                    break
                node = node[k]
            if ok and isinstance(node, dict) and keys[-1] in node:
                node.pop(keys[-1])
                print(f"unset {key}")
            else:
                print(f"skip (absent) {key}")
        save_cfg(path, cfg, had_bom)
        print("written")


if __name__ == "__main__":
    main()
