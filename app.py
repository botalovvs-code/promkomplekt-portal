"""Точка входа: python app.py (или waitress-serve --listen=0.0.0.0:8080 app:app)."""
from __future__ import annotations

import os

from portal import create_app

app = create_app()

if __name__ == "__main__":
    host = os.environ.get("HOST", "127.0.0.1")
    port = int(os.environ.get("PORT", "5000"))
    use_waitress = os.environ.get("USE_WAITRESS", "1").strip().lower() not in ("0", "false", "no")
    if use_waitress:
        try:
            from waitress import serve
        except ImportError:
            serve = None
        if serve is not None:
            print(f"ПромКомплект B2B-портал: http://{host}:{port} (waitress, потоков: 8)")
            serve(app, host=host, port=port, threads=8)
        else:
            print(f"ПромКомплект B2B-портал: http://{host}:{port} (Flask; для продакшена установите waitress)")
            app.run(host=host, port=port, debug=False, threaded=True, use_reloader=False)
    else:
        app.run(host=host, port=port, debug=False, threaded=True, use_reloader=False)
