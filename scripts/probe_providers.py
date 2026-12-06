#!/usr/bin/env python
# -*- coding: utf-8 -*-
"""探查 AstrBot 主体配置里的 Provider 情况（不打印密钥明文）。

用法: probe_providers.py <cmd_config.json>
"""
import json
import sys

SENSITIVE = ("key", "token", "secret", "password", "cookie")


def mask(v):
    if isinstance(v, str) and v:
        return f"<len={len(v)} set>" if any(s in v.lower() for s in ("sk-",)) or len(v) > 40 else v
    return v


def scrub(obj):
    if isinstance(obj, dict):
        return {k: ("<hidden>" if any(s in k.lower() for s in SENSITIVE) and isinstance(v, str) and v else scrub(v))
                for k, v in obj.items()}
    if isinstance(obj, list):
        return [scrub(x) for x in obj]
    return obj


def main():
    with open(sys.argv[1], encoding="utf-8-sig") as f:
        cfg = json.load(f)
    print("top-level keys:", ", ".join(sorted(cfg.keys())))
    providers = cfg.get("provider") or cfg.get("providers") or []
    if isinstance(providers, dict):
        providers = [providers]
    print(f"\nproviders: {len(providers)}")
    for p in providers:
        p = scrub(p)
        print(json.dumps({
            "id": p.get("id"),
            "type": p.get("type") or p.get("provider_type"),
            "model": p.get("model") or p.get("model_config", {}).get("model") if isinstance(p.get("model_config"), dict) else p.get("model"),
            "enable": p.get("enable"),
            "name": p.get("name") or p.get("provider_name"),
        }, ensure_ascii=False))
    for key in ("provider_settings", "provider_config", "default_provider", "llm", "model"):
        if key in cfg:
            print(f"\n{key}: {json.dumps(scrub(cfg[key]), ensure_ascii=False)[:1500]}")
    print("\n服务/平台:", json.dumps({k: ("<set>" if cfg[k] else cfg[k]) for k in cfg if "platform" in k.lower() or "t2i" in k.lower()}, ensure_ascii=False)[:800])


if __name__ == "__main__":
    main()
