#!/usr/bin/env python3
"""Serve this folder on your LAN so you can open it on your iPhone.

    python3 serve.py            # http://<your-mac-ip>:8000
    python3 serve.py 8080

Service workers and "Add to Home Screen" need a secure context: that means
https, or localhost. Over plain http on a LAN address the app still runs and
still stores data, but it will not install or work offline. See README.md.
"""
import http.server, socket, socketserver, sys

PORT = int(sys.argv[1]) if len(sys.argv) > 1 else 8000


class Handler(http.server.SimpleHTTPRequestHandler):
    extensions_map = {
        **http.server.SimpleHTTPRequestHandler.extensions_map,
        '.webmanifest': 'application/manifest+json',
        '.js': 'text/javascript',
    }

    def end_headers(self):
        self.send_header('Cache-Control', 'no-store')
        super().end_headers()


def lan_ip():
    s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    try:
        s.connect(('10.255.255.255', 1))
        return s.getsockname()[0]
    except OSError:
        return '127.0.0.1'
    finally:
        s.close()


if __name__ == '__main__':
    socketserver.TCPServer.allow_reuse_address = True
    with socketserver.TCPServer(('0.0.0.0', PORT), Handler) as httpd:
        print(f'Food Log:  http://localhost:{PORT}   http://{lan_ip()}:{PORT}')
        print('Ctrl-C to stop.')
        httpd.serve_forever()
