# schema_probe.py —— 解析 AstrBot 插件 _conf_schema.json，输出概览或关键词过滤结果
# 用法:
#   python -X utf8 schema_probe.py overview <schema.json>
#   python -X utf8 schema_probe.py flat <schema.json> [out.txt]
#   python -X utf8 schema_probe.py find <schema.json> <kw1,kw2,...>
import json
import sys


def load(path):
    with open(path, "r", encoding="utf-8") as f:
        return json.load(f)


def node_type(node):
    if not isinstance(node, dict):
        return type(node).__name__
    return node.get("type") or ("object" if "items" in node else "?")


def walk(node, prefix=""):
    """Yield (key_path, node) for every leaf entry."""
    if not isinstance(node, dict):
        return
    for key, child in node.items():
        if not isinstance(child, dict):
            continue
        path = f"{prefix}.{key}" if prefix else key
        if node_type(child) == "object" and isinstance(child.get("items"), dict):
            yield path, child
            yield from walk(child["items"], path)
        else:
            yield path, child


def overview(schema, path):
    mode = sys.argv[1]
    rows = list(walk(schema))
    tops = []
    for key, child in schema.items():
        if not isinstance(child, dict):
            continue
        t = node_type(child)
        n = len(list(walk(child.get("items", {}), key))) if t == "object" and isinstance(child.get("items"), dict) else 0
        tops.append((key, t, n, (child.get("description") or "").replace("\n", " ")[:70]))
    print(f"# {path}")
    print(f"顶层分组 {len(tops)} 个，可配置项 {len(rows)} 个")
    print("| key | type | 子项 | description |")
    print("|---|---|---|---|")
    for key, t, n, d in tops:
        print(f"| {key} | {t} | {n} | {d} |")


def flat(schema, out):
    rows = list(walk(schema))
    with open(out, "w", encoding="utf-8") as f:
        for key, child in rows:
            t = node_type(child)
            default = child.get("default", "")
            if isinstance(default, (dict, list)):
                default = json.dumps(default, ensure_ascii=False)[:200]
            f.write(f"{key}\t{t}\t{default}\t{(child.get('description') or '').replace(chr(10), ' ')[:400]}\n")
    print(f"{len(rows)} entries -> {out}")


def find(schema, kws):
    kws = [k.strip().lower() for k in kws.split(",") if k.strip()]
    for key, child in walk(schema):
        desc = (child.get("description") or "").replace("\n", " ")
        blob = f"{key} {desc}".lower()
        if any(k in blob for k in kws):
            t = node_type(child)
            default = child.get("default", "")
            if isinstance(default, (dict, list)):
                default = json.dumps(default, ensure_ascii=False)[:160]
            print(f"[{key}] type={t} default={default!r}")
            print(f"    {desc[:300]}")
            opts = child.get("options")
            if isinstance(opts, list):
                print(f"    options={opts}")


def node(schema, keypath):
    """打印指定 key（点分路径）的完整 schema 定义。"""
    for key, child in walk(schema):
        if key == keypath or key.endswith("." + keypath):
            print(f"=== {key}")
            print(json.dumps(child, ensure_ascii=False, indent=2)[:4000])
            return
    print(f"not found: {keypath}")


if __name__ == "__main__":
    mode = sys.argv[1] if len(sys.argv) > 1 else "overview"
    path = sys.argv[2] if len(sys.argv) > 2 else ""
    schema = load(path)
    if mode == "overview":
        overview(schema, path)
    elif mode == "node":
        node(schema, sys.argv[3])
    elif mode == "flat":
        flat(schema, sys.argv[3] if len(sys.argv) > 3 else "flat.txt")
    elif mode == "find":
        find(schema, sys.argv[3] if len(sys.argv) > 3 else "")
