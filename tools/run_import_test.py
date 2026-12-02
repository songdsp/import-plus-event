"""Run ImportAndCreateEvents.runWithFiles() over the FMOD script server.

usage: python tools/run_import_test.py [--dry] [--no-recursive] [source_dir]
Requires Scripts/ImportAndCreateEvents.js to be loaded (Scripts > Reload).
"""
import json, os, socket, sys, time

args = [a for a in sys.argv[1:] if not a.startswith("--")]
dry = "--dry" in sys.argv
recursive = "--no-recursive" not in sys.argv
src = os.path.abspath(args[0] if args else os.path.join(os.path.dirname(__file__), "..", "test-audio")).replace("\\", "/")
exts = {"wav", "mp3", "ogg", "aif", "aiff", "flac"}

files, ignored = [], []
for root, dirs, names in os.walk(src):
    rel_root = os.path.relpath(root, src).replace("\\", "/")
    depth = 0 if rel_root == "." else rel_root.count("/") + 1
    if depth > 0 and not recursive:
        continue
    for n in names:
        rel = n if depth == 0 else rel_root + "/" + n
        entry = {"absPath": src + "/" + rel, "relPath": rel, "depth": depth}
        (files if n.rsplit(".", 1)[-1].lower() in exts else ignored).append(entry)

js = ("(function(){ if (typeof ImportAndCreateEvents === 'undefined') return 'SCRIPT NOT LOADED - run Scripts > Reload';"
      " return ImportAndCreateEvents.runWithFiles(%s, %s); })()"
      % (json.dumps(files), json.dumps({"dryRun": dry, "source": src, "recursive": recursive,
                                        "ignored": [{"relPath": i["relPath"]} for i in ignored]})))

s = socket.create_connection(("127.0.0.1", 3663), timeout=10)
time.sleep(0.3)
try:
    s.recv(65536)
except socket.timeout:
    pass
s.sendall(js.encode("utf-8"))
buf = b""
s.settimeout(15)
while True:
    try:
        d = s.recv(65536)
        if not d:
            break
        buf += d
        s.settimeout(2)
    except socket.timeout:
        break
s.close()
sys.stdout.buffer.write(buf.replace(b"\n", b"\n") + b"\n")
