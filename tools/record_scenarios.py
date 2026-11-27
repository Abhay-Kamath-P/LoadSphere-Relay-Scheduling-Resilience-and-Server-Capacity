"""Generate browser replays from the companion LoadSphere --stdio executable."""
import json
from pathlib import Path
import subprocess
import sys

def record(engine, directory, name):
    result = {}
    for policy in ("rr", "least", "weighted", "adaptive"):
        for scaling in ([False, True] if name == "registration" else [False]):
            with subprocess.Popen([engine, "--stdio"], cwd=directory, text=True,
                                  stdin=subprocess.PIPE, stdout=subprocess.PIPE) as proc:
                def call(command):
                    proc.stdin.write(command + "\n")
                    proc.stdin.flush()
                    response = json.loads(proc.stdout.readline())
                    if not response.pop("ok"):
                        raise ValueError(command)
                    return response
                call(f"load scenarios/{name}.ls")
                call(f"policy {policy}")
                call(f"scale {int(scaling)} 4 2 5")
                frames, events = [], []
                while True:
                    status = call("status")
                    jobs = [call(f"job {i+1}") for i in range(status["requests"])]
                    frames.append({
                        "tick":status["tick"], "waiting":status["waiting"], "done":status["completed"],
                        "nodes":[{k:n[k] for k in ("id","state","capacity","running","queue","backlog_work")} for n in status["servers"]],
                        "jobs":[{k:j[k] for k in ("id","state","work","remaining","priority","finish")} for j in jobs],
                        "events":events
                    })
                    if status["completed"] == status["requests"]:
                        break
                    events = call("step 1")["events"]
                run = {"frames":frames}
                if name == "capacity":
                    run["sweep"] = call("benchmark 4 20 10")
                result[policy+str(int(scaling))] = run
                call("quit")
    return result

if __name__ == "__main__":
    engine, directory = map(Path, sys.argv[1:])
    out = Path(__file__).resolve().parents[1] / "src/scenarios"
    for name in ("registration","steady","mixed","capacity","timing","recovery"):
        data = record(engine.resolve(), directory, name)
        (out / (name+".json")).write_text(json.dumps(data,separators=(",",":")))
