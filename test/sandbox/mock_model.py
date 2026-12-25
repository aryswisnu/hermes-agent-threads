"""Scripted chat model for the sandbox: mock_model.py <port>

"in depth" takes DEMO_SLOW seconds (default 90), "which" asks the user a question, anything else answers at once.
"""
import json
import os
import sys
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

SLOW = float(os.environ.get("DEMO_SLOW", "90"))


class Handler(BaseHTTPRequestHandler):
    def log_message(self, *_):
        pass

    def send(self, kind, body):
        self.send_response(200)
        self.send_header("Content-Type", kind)
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        self.send("application/json", json.dumps({"object": "list", "data": [{"id": "demo-model", "object": "model"}]}).encode())

    def do_POST(self):
        req = json.loads(self.rfile.read(int(self.headers.get("Content-Length", 0))) or b"{}")
        last = (req.get("messages") or [{}])[-1]
        text = json.dumps(last.get("content") or "").lower() if last.get("role") == "user" else ""
        tools = {t["function"]["name"] for t in req.get("tools") or []}
        if "which" in text and "clarify" in tools:
            args = json.dumps({"questions": [{"question": "Which quarter should I use?", "choices": ["Q3", "Q4"]}]})
            call = {"id": "call_1", "type": "function", "function": {"name": "clarify", "arguments": args}}
            message, finish = {"role": "assistant", "content": None, "tool_calls": [call]}, "tool_calls"
        else:
            if "in depth" in text:
                time.sleep(SLOW)
            message, finish = {"role": "assistant", "content": "All done. The summary is ready for you."}, "stop"
        base = {"id": "x", "created": int(time.time()), "model": "demo-model"}
        usage = {"prompt_tokens": 1, "completion_tokens": 1, "total_tokens": 2}
        if not req.get("stream"):
            choice = {"index": 0, "message": message, "finish_reason": finish}
            self.send("application/json", json.dumps({**base, "object": "chat.completion", "usage": usage, "choices": [choice]}).encode())
            return
        delta = dict(message)
        if delta.get("tool_calls"):
            delta["tool_calls"] = [{**c, "index": i} for i, c in enumerate(delta["tool_calls"])]
        chunks = [
            {**base, "object": "chat.completion.chunk", "usage": usage if f else None, "choices": [{"index": 0, "delta": d, "finish_reason": f}]}
            for d, f in ((delta, None), ({}, finish))
        ]
        self.send("text/event-stream", ("".join(f"data: {json.dumps(c)}\n\n" for c in chunks) + "data: [DONE]\n\n").encode())


ThreadingHTTPServer(("127.0.0.1", int(sys.argv[1])), Handler).serve_forever()
