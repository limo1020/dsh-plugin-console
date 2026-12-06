#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""按「裸 key 名」在插件配置 JSON 的**所有出现位置**同步写值（分组路径 + 顶层 legacy 同时写）。

用法:
  python -X utf8 cfg_apply.py <config.json> <pairs.txt> [--dry]

pairs.txt 每行:  <key>\t<json值>      或   <key>=<json值>
  json 值示例: true / false / 65 / "balanced" / ["a","b"]
说明:
  - 自动备份为 <config>.bak_<ts>
  - 保留 UTF-8 BOM、缩进 4、不转义中文
  - 只有当一个 key 在任何位置都找不到时才报 MISS；其余全部就地改写并打印 旧值 -> 新值
"""
from __future__ import annotations

import json
import shutil
import sys
from datetime import datetime
from pathlib import Path


def walk_find(node, key: str, path: str = "") -> list[tuple[str, dict, str]]:
    """返回 [(点分路径, 父dict, 实际键名)]。"""
    hits: list[tuple[str, dict, str]] = []
    if isinstance(node, dict):
        if key in node:
            hits.append((f"{path}.{key}" if path else key, node, key))
        for k, v in node.items():
            hits.extend(walk_find(v, key, f"{path}.{k}" if path else k))
    elif isinstance(node, list):
        for i, v in enumerate(node):
            hits.extend(walk_find(v, key, f"{path}[{i}]"))
    return hits


def main() -> int:
    if len(sys.argv) < 3:
        print(__doc__)
        return 2
    cfg_path = Path(sys.argv[1])
    pairs_path = Path(sys.argv[2])
    dry = "--dry" in sys.argv
    ts = datetime.now().strftime("%Y%m%d_%H%M%S")

    raw = cfg_path.read_bytes()
    had_bom = raw.startswith(b"\xef\xbb\xbf")
    text = raw.decode("utf-8-sig")
    cfg = json.loads(text)

    pairs: list[tuple[str, object]] = []
    for line in pairs_path.read_text(encoding="utf-8-sig").splitlines():
        line = line.strip()
        if not line or line.startswith("#"):
            continue
        if "\t" in line:
            key, val = line.split("\t", 1)
        elif "=" in line:
            key, val = line.split("=", 1)
        else:
            print(f"[skip malformed] {line}")
            continue
        key, val = key.strip(), val.strip()
        try:
            pairs.append((key, json.loads(val)))
        except json.JSONDecodeError:
            pairs.append((key, val))

    report: list[str] = []
    changed = 0
    missing: list[str] = []
    for key, val in pairs:
        if "." in key:
            # 显式点分路径：精确定位，避免同名 key 误伤
            node = cfg
            ok = True
            for seg in key.split("."):
                if isinstance(node, dict) and seg in node:
                    node = node[seg]
                else:
                    ok = False
                    break
            hits = []
            if ok:
                parent = cfg
                segs = key.split(".")
                for seg in segs[:-1]:
                    parent = parent[seg]
                hits = [(key, parent, segs[-1])]
        else:
            hits = walk_find(cfg, key)
        if not hits:
            missing.append(key)
            report.append(f"MISS\t{key}\t(配置中不存在该 key，未改动)")
            continue
        olds = []
        for path, parent, actual in hits:
            olds.append(f"{parent[actual]!r}")
            parent[actual] = val
        changed += len(hits)
        report.append(f"OK\t{key}\t{len(hits)} 处\t旧={','.join(olds)}\t新={val!r}\t路径={'|'.join(p for p, _, _ in hits)}")

    if not dry:
        shutil.copy2(cfg_path, cfg_path.with_suffix(cfg_path.suffix + f".bak_{ts}"))
        out = json.dumps(cfg, ensure_ascii=False, indent=4)
        cfg_path.write_text(("\ufeff" if had_bom else "") + out, encoding="utf-8")
        report.append(f"\n[write] {cfg_path} 备份={cfg_path.name}.bak_{ts} 共改写 {changed} 处，MISS {len(missing)}: {missing}")
    else:
        report.append(f"\n[dry-run] 将改写 {changed} 处，MISS {len(missing)}: {missing}")

    print("\n".join(report))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
