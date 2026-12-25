"""Compare the registered contracts in two checkouts. Use only disposable stores."""
import asyncio
import hashlib
import inspect
import json
import re
import subprocess
import sys
import tempfile
from pathlib import Path
from unittest.mock import patch

SERVICE = Path("services/jobs-radar")
EXT = Path("extensions/speedyapply-local/src/custom")


def inventory(root):
    sys.path.insert(0, str(root / SERVICE))
    from jobs_radar import browser_control
    from jobs_radar.http_routes import RouteAPI
    from jobs_radar.server import create_server
    from jobs_radar.store import Store

    result = {}
    route = RouteAPI.route
    def collect(*args, **kwargs):
        params = inspect.signature(route).bind(*args, **kwargs).arguments
        model = params.get("model")
        if model is not None and hasattr(model, "model_json_schema"):
            for method in params["methods"]:
                if method != "GET":
                    result[f'{mode} request {method} {params["path"]}'] = model.model_json_schema()
        return route(*args, **kwargs)

    with tempfile.TemporaryDirectory() as temp, patch.object(RouteAPI, "route", collect):
        store = Store(Path(temp) / "contracts.sqlite")
        for mode in ("off", "observe", "full"):
            with patch.object(browser_control, "observable", lambda: mode != "off"), \
                    patch.object(browser_control, "enabled", lambda: mode == "full"):
                server = create_server(store, "http://127.0.0.1:8796")
                for tool in asyncio.run(server.list_tools()):
                    result[f"{mode} MCP {tool.name}"] = tool.model_dump(mode="json", by_alias=True)
                for handler in server.streamable_http_app().routes:
                    if handler.path.startswith("/api/"):
                        for method in handler.methods - {"HEAD"}:
                            result[f"{mode} HTTP {method} {handler.path}"] = True
    bridge = (root / EXT / "site-bridge.js").read_text()
    site = "\n".join(p.read_text() for p in (root / SERVICE / "web/src").rglob("*.ts*") if p.is_file())
    def messages(source, pattern):
        return set(re.findall(pattern + r"""\s*['"](jobs:[a-z-]+)['"]""", source))
    for side, code in [("web", site), ("bridge", bridge)]:
        for value in messages(code, r"(?:postMessage\(\s*\{\s*type:|request\(|send\()"):
            result[f"{side} sends {value}"] = True
        for value in messages(code, r"data\??\.type\s*[!=]==?"):
            result[f"{side} receives {value}"] = True
    for p in (root / EXT).glob("*.js*"):
        for value in messages(p.read_text(), r"(?:message|msg|m)\??\.type\s*?[!=]==?"):
            result[f"extension receives {value}"] = True
    return result


def review_company_lookup(old, now, mode):
    """Account for the one transition from two searches to one. Keep checking every other field."""
    prefix = f"{mode} MCP "
    previous = prefix + "find_application_records"
    lookup = prefix + "list_application_states"
    if previous not in old or previous in now or lookup not in old or lookup not in now:
        return
    properties = old[lookup]["inputSchema"]["properties"]
    properties.setdefault("company", {**properties["application_id"], "title": "Company"})
    for name in ("list_application_states", "record_unmatched_recruiting_email", "get_company_directions"):
        key = prefix + name
        if key in old and key in now:
            old[key]["description"] = now[key]["description"]
    if old[lookup] == now[lookup]:
        del old[previous]
        print("Merged", previous, "into", lookup)


# Reviewed public-to-owner-login transition. Compare both complete tool definitions,
# including their descriptions. Subsequent edits to the same tools still fail CI.
MAIL_CHANGES = {
    "list_application_states": (
        "699e0897bf1657ff23d0b5c37463b4ff79937a2d5d727a5efa383174bc7663b7",
        "3cf6c42a0d337587e39a6f4da781c55edb9e7a256b12600e4b8166f067041e07",
    ),
    "update_application_progress": (
        "1f87fc4af0b0546322f0f2b117d943b44a5e83b1af7750ecc08eb0d6658b5186",
        "08500c785b5b6b1e9cb474a6a98659befe1e46eb37308bdc05c975794ce18f26",
    ),
}


def review_mail_retirement(old, now, mode):
    prefix = mode + " "
    removed = {prefix + suffix for suffix in (
        "MCP finish_recruiting_sync", "MCP get_recruiting_sync_state",
        "MCP record_unmatched_recruiting_email", "HTTP POST /api/manage/progress-review",
        "request POST /api/manage/progress-review",
    )}
    if not removed <= old.keys() or removed & now.keys():
        return
    for name, expected in MAIL_CHANGES.items():
        key = prefix + "MCP " + name
        actual = tuple(hashlib.sha256(json.dumps(snapshot.get(key), sort_keys=True).encode()).hexdigest()
                       for snapshot in (old, now))
        if actual != expected:
            return
    for key in removed:
        del old[key]
    for name in MAIL_CHANGES:
        key = prefix + "MCP " + name
        old[key] = now[key]
    print("Reviewed recruiting-mail retirement:", mode)


def main():
    root = Path(__file__).resolve().parents[3]
    if len(sys.argv) == 3 and sys.argv[1] == "--snapshot":
        print(json.dumps(inventory(Path(sys.argv[2]))))
        return
    def snapshot(folder):
        return json.loads(subprocess.check_output([sys.executable, "-B", __file__, "--snapshot", folder]))
    now = snapshot(root)
    if "full MCP list_board_jobs" not in now:
        raise SystemExit("Board listing is absent from the registered MCP surface")
    for direction, peer in (("web", "bridge"), ("bridge", "web")):
        sent = {k.split()[-1] for k in now if k.startswith(direction+" sends ")}
        heard = {k.split()[-1] for k in now if k.startswith(peer+" receives ")}
        if not sent or sent != heard:
            raise SystemExit(f"{direction} → {peer}: unmatched messages {sorted(sent ^ heard)}")
    print("Website and extension bridge match. Full MCP count:", sum(k.startswith("full MCP ") for k in now))
    if len(sys.argv) < 2 or sys.argv[1] in ("", "0" * 40):
        return
    base = sys.argv[1]
    if not re.fullmatch("[0-9a-f]{40}", base):
        raise SystemExit("Expected a complete base commit")
    with tempfile.TemporaryDirectory() as temp:
        archive = Path(temp) / "base.tar"
        subprocess.run(["git", "archive", "--output", archive, base, str(SERVICE), str(EXT)], cwd=root, check=True)
        import tarfile
        with tarfile.open(archive) as files:
            files.extractall(temp, filter="data")
        old = snapshot(temp)
    for mode in ("off", "observe", "full"):
        review_company_lookup(old, now, mode)
        review_mail_retirement(old, now, mode)
    # Only removals reviewed against the previous release may cross this boundary.
    retired = {"extension receives jobs:responses-read", "extension receives jobs:responses-edit",
               # The old popup and its private build-ID listener retired together.
               "extension receives jobs:runtime-version", "web receives jobs:launch-error",
               *(f"{mode} HTTP GET /api/manage/applications" for mode in ("off", "observe", "full"))}
    incompatible = []
    for key in sorted(old.keys() | now.keys()):
        if key not in now:
            print("Removed", key)
            if key not in retired:
                incompatible.append(key)
        elif key not in old:
            print("Added", key)
        elif old[key] != now[key]:
            print("Changed contract", key)
            incompatible.append(key)
    if incompatible:
        raise SystemExit("Review removed or changed contracts before merging: " + ", ".join(incompatible))


if __name__ == "__main__":
    main()
