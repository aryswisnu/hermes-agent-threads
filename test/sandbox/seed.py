"""Seed a throwaway HERMES_HOME with made-up agents and threads.

seed.py <hermes_home> <model_port> <webapp_port> <hermes_checkout>
"""
import pathlib
import shutil
import sys
import time

home, model_port, web_port, repo = pathlib.Path(sys.argv[1]), sys.argv[2], sys.argv[3], sys.argv[4]
sys.path.insert(0, repo)
if "sandbox" not in str(home):
    sys.exit(f"refusing to seed {home}: not a sandbox path")

import hermes_bootstrap  # noqa: E402,F401  (puts Hermes' own packages on the path)
from hermes_state import SessionDB  # noqa: E402

CONFIG = f"""model:
  default: demo-model
  provider: demo
providers:
  demo:
    api: http://127.0.0.1:{model_port}/v1
    name: Demo
    api_mode: chat_completions
    key_env: DEMO_API_KEY
    models:
      demo-model: {{}}
    context_length: 64000
auxiliary:
  title_generation:
    enabled: false
approvals:
  mode: "off"
webapp:
  enabled: true
  port: {web_port}
tools:
  tool_search:
    defer: []
"""
# agent -> [(title, hours since it finished)]
AGENTS = {
    "default": [("Plan the week", 2), ("Trip packing list", 27), ("Summarise the all-hands notes", 50), ("Compare standing desks", 220)],
    "research": [("Market size for e-bikes", 1), ("Read three papers on batteries", 30), ("Competitor pricing table", 240)],
    "finance": [("Q4 invoice check", 3), ("Travel budget questions", 52), ("Reconcile November receipts", 260)],
    "coder": [("Fix login redirect", 4), ("Speed up the test suite", 28), ("Upgrade the date library", 300)],
}
now = time.time()
for agent, threads in AGENTS.items():
    root = home if agent == "default" else home / "profiles" / agent
    root.mkdir(parents=True, exist_ok=True)
    (root / "config.yaml").write_text(CONFIG)
    (root / ".env").write_text("DEMO_API_KEY=sandbox\n")
    db = SessionDB(root / "state.db")
    for n, (title, hours) in enumerate(threads):
        sid = f"demo-{agent}-{n}"
        db.create_session(sid, "desktop", model="demo-model")
        at = now - 3600 * hours
        db.append_message(sid, "user", f"{title}, please.", timestamp=at - 60)
        db.append_message(sid, "assistant", f"All done. {title}: finished, with a short summary ready for you.", timestamp=at)
        db.set_session_title(sid, title)
dest = home / "plugins" / "agent-threads"
shutil.copytree(pathlib.Path(__file__).parents[2], dest, ignore=shutil.ignore_patterns(".git", "test", "assets"))
print("seeded", home)
