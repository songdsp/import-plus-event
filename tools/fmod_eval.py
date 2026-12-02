import socket, sys, time
code = open(sys.argv[1], encoding='utf-8').read() if len(sys.argv) > 1 else sys.stdin.read()
s = socket.create_connection(("127.0.0.1", 3663), timeout=10)
time.sleep(0.3)
try:
    greet = s.recv(65536)
except socket.timeout:
    greet = b""
s.sendall(code.encode("utf-8"))
buf = b""; s.settimeout(3)
while True:
    try:
        d = s.recv(65536)
        if not d: break
        buf += d
    except socket.timeout:
        break
s.close()
sys.stdout.buffer.write(b"[greet] " + greet + b"\n" + buf + b"\n")
