"""Windows desktop smoke test. Run after building the C executable."""
import time
import tkinter as tk

from dashboard import Dashboard


def wait(root, condition):
    until = time.monotonic() + 10
    while not condition():
        root.update()
        if time.monotonic() >= until:
            raise AssertionError("Dashboard did not respond within 10 seconds")
        time.sleep(0.01)
    root.update()


def main():
    root = tk.Tk()
    app = Dashboard(root)
    try:
        wait(root, lambda: app.backend_ready)
        for _ in range(4):
            app.step()
            wait(root, lambda: not app.busy)
        assert app.snapshot["tick"] == 4
        assert app.snapshot["servers"][0]["state"] == 2
        transfer = next(event for event in app.events if event["kind"] == "redistribute")
        app.lookup(transfer["job"])
        wait(root, lambda: not app.busy)
        assert "released from server" in app.inspector.get("1.0", "end")
        assert app.flow.find_all()

        app.tabs.select(app.compare_tab)
        app.compare()
        wait(root, lambda: bool(app.comparison))
        assert len(app.compare_table.get_children()) == 4
        assert app.compare_canvas.find_all()

        app.scenario.set("Capacity sweep")
        app.load()
        wait(root, lambda: not app.busy)
        app.tabs.select(app.capacity_tab)
        app.benchmark()
        wait(root, lambda: bool(app.rates))
        assert app.rates[0]["passed"] and not app.rates[1]["passed"]
        assert app.capacity_canvas.find_all()

        app.scenario.set("Two-job timing")
        app.load()
        wait(root, lambda: not app.busy)
        app.tabs.select(app.simulation)
        app.step()
        wait(root, lambda: not app.busy)
        assert app.snapshot["tick"] == 1
        app.reset()
        wait(root, lambda: not app.busy)
        assert app.snapshot["tick"] == 0 and not app.events
        print("Desktop smoke test passed")
    finally:
        app.close()


if __name__ == "__main__":
    main()
