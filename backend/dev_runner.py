"""Local development & production runner that self-bootstraps Python dependencies if needed."""

from __future__ import annotations

import os
import shutil
import signal
import socket
import subprocess
import sys
import tempfile
import time
import urllib.request
from pathlib import Path

ROOT_DIR = Path(__file__).resolve().parent.parent
BACKEND_DIR = ROOT_DIR / "backend"
VENV_DIR = BACKEND_DIR / ".venv"
PYTHON_BIN = VENV_DIR / "bin" / "python"
PIP_BIN = VENV_DIR / "bin" / "pip"
REQUIREMENTS_FILE = BACKEND_DIR / "requirements.txt"
VITE_BIN = ROOT_DIR / "node_modules" / ".bin" / "vite"


def _has_backend_deps(python_exe: str) -> bool:
    try:
        res = subprocess.run(
            [python_exe, "-c", "import fastapi, uvicorn, sqlalchemy, pymysql, dotenv, pydantic"],
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
            check=False,
        )
        return res.returncode == 0
    except OSError:
        return False


def _ensure_python_env() -> str:
    """Return a Python executable with backend dependencies installed, bootstrapping .venv if missing."""
    if PYTHON_BIN.exists() and _has_backend_deps(str(PYTHON_BIN)):
        return str(PYTHON_BIN)

    if _has_backend_deps(sys.executable):
        return sys.executable

    print("[dev_runner] Bootstrapping Python backend environment...", file=sys.stderr, flush=True)
    if VENV_DIR.exists() and not PYTHON_BIN.exists():
        shutil.rmtree(VENV_DIR, ignore_errors=True)

    if not PYTHON_BIN.exists():
        res = subprocess.run([sys.executable, "-m", "venv", str(VENV_DIR)], check=False)
        if res.returncode != 0:
            shutil.rmtree(VENV_DIR, ignore_errors=True)
            subprocess.run([sys.executable, "-m", "venv", "--without-pip", str(VENV_DIR)], check=True)

    if not PIP_BIN.exists():
        with tempfile.NamedTemporaryFile(suffix=".py", delete=False) as tmp:
            get_pip_path = tmp.name
        try:
            urllib.request.urlretrieve("https://bootstrap.pypa.io/get-pip.py", get_pip_path)
            subprocess.run([str(PYTHON_BIN), get_pip_path, "--no-warn-script-location"], check=True)
        finally:
            try:
                os.unlink(get_pip_path)
            except OSError:
                pass

    subprocess.run(
        [str(PYTHON_BIN), "-m", "pip", "install", "--no-cache-dir", "-r", str(REQUIREMENTS_FILE)],
        check=True,
    )
    return str(PYTHON_BIN)


def _cleanup_stale_uvicorn() -> None:
    """Terminate any leftover uvicorn main:app child processes without touching shells."""
    my_pid = os.getpid()
    proc_dir = Path("/proc")
    if not proc_dir.exists():
        return
    for entry in proc_dir.iterdir():
        if not entry.name.isdigit():
            continue
        pid = int(entry.name)
        if pid == my_pid:
            continue
        try:
            cmdline = (entry / "cmdline").read_bytes().replace(b"\x00", b" ").decode("utf-8", "ignore")
        except OSError:
            continue
        if "uvicorn" in cmdline and "main:app" in cmdline and "--port 8001" in cmdline and "dev_runner.py" not in cmdline:
            try:
                os.kill(pid, signal.SIGTERM)
                time.sleep(0.2)
            except OSError:
                pass


def main() -> int:
    args = sys.argv[1:]
    if "--prod" in args:
        python_exe = _ensure_python_env()
        port = os.getenv("PORT", "3000")
        cmd = [
            python_exe,
            "-m",
            "uvicorn",
            "main:app",
            "--app-dir",
            str(BACKEND_DIR),
            "--host",
            "0.0.0.0",
            "--port",
            port,
            "--proxy-headers",
            "--forwarded-allow-ips",
            "*",
        ]
        os.execv(python_exe, cmd)
        return 0

    _cleanup_stale_uvicorn()
    python_exe = _ensure_python_env()

    backend_cmd = [
        python_exe,
        "-m",
        "uvicorn",
        "main:app",
        "--app-dir",
        str(BACKEND_DIR),
        "--host",
        "127.0.0.1",
        "--port",
        "8001",
    ]

    vite_args = list(args) if args else ["--port", "3000", "--host", "0.0.0.0"]
    if not any(a == "--port" or a.startswith("--port=") for a in vite_args):
        vite_args = [*vite_args, "--port", "3000"]
    if not any(a == "--host" or a.startswith("--host=") for a in vite_args):
        vite_args = [*vite_args, "--host", "0.0.0.0"]
    frontend_cmd = [str(VITE_BIN), "frontend", *vite_args]

    env = os.environ.copy()
    env.setdefault("PYTHONUNBUFFERED", "1")

    backend_proc = subprocess.Popen(backend_cmd, cwd=str(ROOT_DIR), env=env)
    procs: list[subprocess.Popen[bytes]] = [backend_proc]

    def shutdown(*_args: object) -> None:
        for proc in procs:
            if proc.poll() is None:
                try:
                    proc.terminate()
                except OSError:
                    pass
        deadline = time.time() + 3.0
        for proc in procs:
            if proc.poll() is None:
                remaining = max(0.1, deadline - time.time())
                try:
                    proc.wait(timeout=remaining)
                except subprocess.TimeoutExpired:
                    try:
                        proc.kill()
                    except OSError:
                        pass

    signal.signal(signal.SIGTERM, lambda s, f: (shutdown(), sys.exit(0)))
    signal.signal(signal.SIGINT, lambda s, f: (shutdown(), sys.exit(0)))

    wait_deadline = time.monotonic() + 15.0
    while time.monotonic() < wait_deadline:
        code = backend_proc.poll()
        if code is not None:
            print(f"[dev_runner] backend exited with code {code} before listening on 127.0.0.1:8001", file=sys.stderr, flush=True)
            return code
        try:
            with socket.create_connection(("127.0.0.1", 8001), timeout=0.25):
                break
        except OSError:
            time.sleep(0.1)

    frontend_proc = subprocess.Popen(frontend_cmd, cwd=str(ROOT_DIR), env=env)
    procs.append(frontend_proc)

    try:
        while True:
            for name, proc in (("backend", backend_proc), ("frontend", frontend_proc)):
                code = proc.poll()
                if code is not None:
                    print(f"[dev_runner] {name} exited with code {code}", file=sys.stderr, flush=True)
                    shutdown()
                    return code
            time.sleep(0.25)
    finally:
        shutdown()


if __name__ == "__main__":
    raise SystemExit(main())
