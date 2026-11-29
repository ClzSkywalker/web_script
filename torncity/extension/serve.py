"""本地预览服务器：以本文件所在目录（extension/）为根，不依赖 shell cwd。
用法：python serve.py [端口]（默认 8188）"""
import functools
import http.server
import os
import sys

ROOT = os.path.dirname(os.path.abspath(__file__))
PORT = int(sys.argv[1]) if len(sys.argv) > 1 else 8188

handler = functools.partial(http.server.SimpleHTTPRequestHandler, directory=ROOT)
print(f"Serving {ROOT} at http://127.0.0.1:{PORT}/")
http.server.ThreadingHTTPServer(("127.0.0.1", PORT), handler).serve_forever()
