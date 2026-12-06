"""Run the whole backend locally: the API (LangGraph, MCP, REST) and one A2A server per agent.

    python -m app.cli.dev            # api :8000, design :8101, pricing :8102, documentation :8103
    python -m app.cli.dev api        # only the API (used by the launcher)

Each process writes to this console with a [name] prefix; database credentials in log lines are
masked. Ctrl+C stops everything. A stopped agent does not stop the others: the workflow reports
that agent as unavailable.
"""

import asyncio
import os
import re
import signal
import subprocess
import sys
import threading
from pathlib import Path

AGENTS = {"design": "design", "pricing": "pricing", "documentation": "documentation_execution"}
SECRET_IN_URL = re.compile(r"://[^@\s/]*@")


def load_env(path: Path = Path(".env")):
    """Fill os.environ from .env without overriding real environment variables."""
    if not path.exists():
        return
    for line in path.read_text(encoding="utf-8").splitlines():
        line = line.strip()
        if line and not line.startswith("#") and "=" in line:
            key, value = line.split("=", 1)
            os.environ.setdefault(key.strip(), value.strip().strip('"').strip("'"))


def run_api():
    import uvicorn

    host = os.getenv("API_HOST", "127.0.0.1")
    port = int(os.getenv("API_PORT", "8000"))
    server = uvicorn.Server(uvicorn.Config("app.main:app", host=host, port=port))
    # psycopg's async driver cannot use Windows' default Proactor loop.
    loop_factory = asyncio.SelectorEventLoop if sys.platform == "win32" else None
    asyncio.run(server.serve(), loop_factory=loop_factory)


def pipe(name: str, stream):
    """Copy one process's output to this console. It must keep reading whatever happens: a child
    whose pipe is no longer drained blocks on its next print (an agent would hang mid-task)."""
    width = max(len(n) for n in ["api", *AGENTS])
    for raw in iter(stream.readline, b""):
        line = SECRET_IN_URL.sub("://***@", raw.decode("utf-8", errors="replace").rstrip())
        try:
            print(f"[{name:<{width}}] {line}", flush=True)
        except Exception:  # noqa: BLE001 - a line that cannot be shown is dropped, not fatal
            pass


def main():
    # Redirected to a file on Windows the console encoding is cp1252: write UTF-8 instead, and
    # replace anything that still cannot be encoded (e.g. "→" in an agent's log line).
    for stream in (sys.stdout, sys.stderr):
        if hasattr(stream, "reconfigure"):
            stream.reconfigure(encoding="utf-8", errors="replace")
    load_env()
    if sys.argv[1:] == ["api"]:
        run_api()
        return
    env = {**os.environ, "PYTHONIOENCODING": "utf-8", "PYTHONUNBUFFERED": "1"}
    commands = {"api": [sys.executable, "-m", "app.cli.dev", "api"]}
    commands.update({name: [sys.executable, "-m", "app.agents.server", agent]
                     for name, agent in AGENTS.items()})
    processes = {}
    for name, command in commands.items():
        process = subprocess.Popen(command, env=env, stdout=subprocess.PIPE, stderr=subprocess.STDOUT)
        processes[name] = process
        threading.Thread(target=pipe, args=(name, process.stdout), daemon=True).start()

    def stop(*_):
        for process in processes.values():
            if process.poll() is None:
                process.terminate()

    signal.signal(signal.SIGINT, stop)
    signal.signal(signal.SIGTERM, stop)
    try:
        while any(p.poll() is None for p in processes.values()):
            for name, process in processes.items():
                if process.poll() is not None and not getattr(process, "_reported", False):
                    process._reported = True
                    print(f"[{name}] oprit (cod {process.returncode})", flush=True)
            threading.Event().wait(0.5)
    finally:
        stop()


if __name__ == "__main__":
    main()
