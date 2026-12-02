"""Re-evaluate Scripts/ImportAndCreateEvents.js over TCP without re-registering the menu item.
The menu keeps pointing at the previously loaded version until Scripts > Reload."""
import os, socket, sys, time
path = os.path.join(os.path.dirname(__file__), "..", "Scripts", "ImportAndCreateEvents.js")
src = open(path, encoding="utf-8").read()
js = ("(function(){ var orig = studio.menu.addMenuItem; studio.menu.addMenuItem = function(){};"
      " try { (function(){ %s }).call(this); } finally { studio.menu.addMenuItem = orig; }"
      " return typeof ImportAndCreateEvents; }).call(this)" % src)
s = socket.create_connection(("127.0.0.1", 3663), timeout=10); time.sleep(0.3)
try: s.recv(65536)
except socket.timeout: pass
s.sendall(js.encode("utf-8")); s.settimeout(3); buf = b""
while True:
    try:
        d = s.recv(65536)
        if not d: break
        buf += d
    except socket.timeout: break
sys.stdout.buffer.write(buf + b"\n")
