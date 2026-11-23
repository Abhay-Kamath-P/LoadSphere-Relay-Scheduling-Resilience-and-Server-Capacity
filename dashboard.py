"""LoadSphere Relay desktop dashboard."""
import csv
import json
import os
from pathlib import Path
from queue import Empty, Queue
import subprocess
import threading
import tkinter as tk
from tkinter import filedialog, simpledialog, ttk

ROOT = Path(__file__).resolve().parent
SCENARIOS = {
    "Registration outage": "registration", "Steady traffic": "steady",
    "Mixed workload": "mixed", "Capacity sweep": "capacity",
    "Two-job timing": "timing", "Recovery edge case": "recovery",
}
POLICIES = {
    "Round Robin": "rr", "Least Connections": "least",
    "Weighted Least Load": "weighted", "Priority-Aware Adaptive": "adaptive",
}
POLICY_NAMES = {code: name for name, code in POLICIES.items()}
INK, MUTED, PAPER, WHITE = "#152635", "#506575", "#eef3f5", "#ffffff"
BLUE, MINT, AMBER, RED = "#245cb4", "#54dfbc", "#e5b56d", "#ff928a"
NAVY, PANEL, GRID, PALE = "#102534", "#173445", "#2c5062", "#c8d9e1"
FONT = "Segoe UI"


class Engine:
    def __init__(self):
        self.process = None

    def call(self, command):
        if not self.process or self.process.poll() is not None:
            executable = ROOT / ("loadsphere.exe" if os.name == "nt" else "loadsphere")
            self.process = subprocess.Popen(
                [str(executable), "--stdio"], cwd=ROOT, text=True, encoding="utf-8",
                stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
            )
        self.process.stdin.write(command + "\n")
        self.process.stdin.flush()
        line = self.process.stdout.readline()
        if not line:
            raise RuntimeError("The C engine exited. Restart the engine to continue.")
        result = json.loads(line)
        if not result.get("ok"):
            raise RuntimeError(f"Engine rejected: {command}")
        return result

    def close(self):
        if self.process:
            if self.process.poll() is None:
                self.process.terminate()
            self.process.wait()
            self.process.stdin.close()
            self.process.stdout.close()
            self.process = None


def entry(parent, variable, width=6):
    field = ttk.Entry(parent, textvariable=variable, width=width)
    field.pack(side="left", padx=(4, 12))
    return field


class Dashboard:
    def __init__(self, root):
        self.root = root
        root.title("LoadSphere Relay")
        root.geometry("1320x800")
        root.minsize(1040, 680)
        root.configure(bg=PAPER)
        self.engine = Engine()
        self.results = Queue()
        self.busy = False
        self.playing = False
        self.play_timer = None
        self.closed = False
        self.snapshot = {}
        self.events = []
        self.latest = []
        self.selected_server = None
        self.selected_job = None
        self.comparison = []
        self.rates = []
        self.backend_ready = False
        self.scenario = tk.StringVar(value="Registration outage")
        self.policy = tk.StringVar(value="Priority-Aware Adaptive")
        self.delay = tk.StringVar(value="Normal")
        self.scaling = tk.BooleanVar(value=True)
        self.message = tk.StringVar(value="Connecting to the C engine…")
        self.tick_text = tk.StringVar(value="Tick 00")
        self.summary = tk.StringVar()
        self.setup_styles()
        self.build()
        root.protocol("WM_DELETE_WINDOW", self.close)
        root.after(25, self.poll)
        self.load()

    def setup_styles(self):
        style = ttk.Style(self.root)
        style.theme_use("clam")
        style.configure(".", font=(FONT, 10), foreground=INK, background=PAPER)
        style.configure("TButton", padding=(10, 5))
        style.configure("Primary.TButton", background=BLUE, foreground=WHITE)
        style.map("Primary.TButton", background=[("disabled", "#899aab"), ("active", "#194686")])
        style.configure("TNotebook", borderwidth=0)
        style.configure("TNotebook.Tab", padding=(18, 7))
        style.map("TNotebook.Tab", background=[("selected", WHITE)])
        style.configure("Treeview", rowheight=26, background=WHITE, fieldbackground=WHITE)
        style.configure("Treeview.Heading", font=(FONT, 9, "bold"), padding=4)

    def build(self):
        shell = ttk.Frame(self.root, padding=(22, 12))
        shell.pack(fill="both", expand=True)
        header = ttk.Frame(shell)
        header.pack(fill="x", pady=(0, 10))
        ttk.Label(header, text="LoadSphere Relay", font=(FONT, 25, "bold")).pack(side="left")
        ttk.Label(header, textvariable=self.tick_text, font=("Consolas", 15, "bold"),
                  foreground=BLUE).pack(side="right")
        self.tabs = ttk.Notebook(shell)
        self.tabs.pack(fill="both", expand=True)
        self.simulation = ttk.Frame(self.tabs, padding=10)
        self.compare_tab = ttk.Frame(self.tabs, padding=12)
        self.capacity_tab = ttk.Frame(self.tabs, padding=12)
        for page, text in ((self.simulation, "Simulation"), (self.compare_tab, "Compare"),
                           (self.capacity_tab, "Capacity")):
            self.tabs.add(page, text=text)
        footer = ttk.Frame(shell)
        footer.pack(fill="x", pady=(5, 0))
        ttk.Label(footer, textvariable=self.message, foreground=MUTED).pack(side="left")
        ttk.Button(footer, text="Restart engine", command=lambda: self.load(restart=True)).pack(side="right")
        self.build_simulation()
        self.build_compare()
        self.build_capacity()

    def build_simulation(self):
        toolbar = ttk.Frame(self.simulation)
        toolbar.pack(fill="x")
        self.scenario_picker = ttk.Combobox(toolbar, textvariable=self.scenario,
                                            values=tuple(SCENARIOS), state="readonly", width=19)
        self.scenario_picker.pack(side="left", padx=(0, 6))
        self.scenario_picker.bind("<<ComboboxSelected>>", lambda _: self.load())
        self.policy_picker = ttk.Combobox(toolbar, textvariable=self.policy,
                                          values=tuple(POLICIES), state="readonly", width=22)
        self.policy_picker.pack(side="left", padx=(0, 8))
        self.policy_picker.bind("<<ComboboxSelected>>", lambda _: self.set_policy())
        self.play_button = ttk.Button(toolbar, text="Play", style="Primary.TButton", command=self.toggle)
        self.play_button.pack(side="left", padx=3)
        self.step_button = ttk.Button(toolbar, text="Step", command=self.step)
        self.step_button.pack(side="left", padx=3)
        self.reset_button = ttk.Button(toolbar, text="Reset", command=self.reset)
        self.reset_button.pack(side="left", padx=3)
        ttk.Combobox(toolbar, width=7, state="readonly", textvariable=self.delay,
                     values=("Slow", "Normal", "Fast")).pack(side="left", padx=6)
        self.scale_control = ttk.Checkbutton(toolbar, text="Auto-scale", variable=self.scaling,
                                            command=self.set_scale)
        self.scale_control.pack(side="right")
        ttk.Label(self.simulation, textvariable=self.summary, font=(FONT, 11)).pack(
            anchor="w", pady=(8, 6))
        body = ttk.Panedwindow(self.simulation, orient="horizontal")
        body.pack(fill="both", expand=True)
        diagram = ttk.Frame(body)
        detail = ttk.Frame(body, padding=(10, 0, 0, 0))
        body.add(diagram, weight=4)
        body.add(detail, weight=1)
        self.flow = tk.Canvas(diagram, bg=NAVY, height=280, highlightthickness=0)
        self.flow.pack(fill="both", expand=True)
        self.flow.bind("<Configure>", lambda _: self.draw_flow())
        self.flow.bind("<MouseWheel>", lambda event: self.flow.yview_scroll(-event.delta // 120, "units"))
        event_bar = ttk.Frame(diagram)
        event_bar.pack(fill="x", pady=(7, 2))
        ttk.Label(event_bar, text="Event timeline", font=(FONT, 11, "bold")).pack(side="left")
        ttk.Button(event_bar, text="All servers", command=lambda: self.pick_server(None)).pack(side="right")
        self.timeline = self.table(diagram, ("Tick", "Event", "Request", "Server"), 4)
        self.timeline.bind("<<TreeviewSelect>>", self.timeline_click)
        ttk.Label(detail, text="Request inspector", font=(FONT, 13, "bold")).pack(anchor="w")
        lookup = ttk.Frame(detail)
        lookup.pack(fill="x", pady=5)
        self.job_id = tk.StringVar()
        field = entry(lookup, self.job_id)
        field.bind("<Return>", lambda _: self.lookup())
        ttk.Button(lookup, text="Find", command=self.lookup).pack(side="left")
        self.inspector = tk.Text(detail, width=29, height=12, bg=WHITE, fg=INK,
                                 relief="flat", padx=9, pady=6, font=(FONT, 10), wrap="word")
        self.inspector.pack(fill="both", expand=True)
        self.inspect_text("Select a request in the flow or timeline.")
        ttk.Button(detail, text="Add request", command=self.add_request).pack(fill="x", pady=(7, 3))
        actions = ttk.Frame(detail)
        actions.pack(fill="x")
        ttk.Button(actions, text="Fail server", command=lambda: self.incident("fail")).pack(side="left")
        ttk.Button(actions, text="Recover", command=lambda: self.incident("recover")).pack(side="right")

    def table(self, parent, columns, height):
        frame = ttk.Frame(parent)
        frame.pack(fill="both", expand=True)
        table = ttk.Treeview(frame, columns=columns, show="headings", height=height)
        scrollbar = ttk.Scrollbar(frame, orient="vertical", command=table.yview)
        scrollbar.pack(side="right", fill="y")
        table.configure(yscrollcommand=scrollbar.set)
        table.pack(fill="both", expand=True)
        for column in columns:
            table.heading(column, text=column)
            table.column(column, width=92, minwidth=55, anchor="w")
        return table

    def build_compare(self):
        toolbar = ttk.Frame(self.compare_tab)
        toolbar.pack(fill="x", pady=(0, 8))
        ttk.Label(toolbar, text="Observation ticks").pack(side="left")
        self.window = tk.StringVar(value="10")
        entry(toolbar, self.window)
        ttk.Button(toolbar, text="Compare policies", style="Primary.TButton",
                   command=self.compare).pack(side="left", padx=4)
        ttk.Button(toolbar, text="Export CSV", command=self.export).pack(side="left", padx=4)
        self.compare_canvas = tk.Canvas(self.compare_tab, height=245, bg=WHITE, highlightthickness=0)
        self.compare_canvas.pack(fill="both", expand=True)
        self.compare_canvas.bind("<Configure>", lambda _: self.draw_comparison())
        self.compare_table = self.table(
            self.compare_tab, ("Policy", "Status", "Throughput", "Peak queue", "Misses", "Active ticks"), 4)
        self.compare_table.column("Policy", width=220)

    def build_capacity(self):
        toolbar = ttk.Frame(self.capacity_tab)
        toolbar.pack(fill="x", pady=(0, 8))
        self.max_rate = tk.StringVar(value="4")
        self.bench_window = tk.StringVar(value="20")
        self.target = tk.StringVar(value="10")
        for name, var in (("Max requests / tick", self.max_rate), ("Window ticks", self.bench_window),
                          ("Target ticks", self.target)):
            ttk.Label(toolbar, text=name).pack(side="left")
            entry(toolbar, var)
        ttk.Button(toolbar, text="Run sweep", style="Primary.TButton",
                   command=self.benchmark).pack(side="left")
        self.capacity_title = tk.StringVar(value="Run a capacity sweep for the current server setup.")
        self.capacity_detail = tk.StringVar()
        ttk.Label(self.capacity_tab, textvariable=self.capacity_title,
                  font=(FONT, 12, "bold")).pack(anchor="w", pady=(3, 5))
        self.capacity_canvas = tk.Canvas(self.capacity_tab, height=250, bg=WHITE, highlightthickness=0)
        self.capacity_canvas.pack(fill="both", expand=True)
        self.capacity_canvas.bind("<Configure>", lambda _: self.draw_capacity())
        ttk.Label(self.capacity_tab, textvariable=self.capacity_detail).pack(anchor="w", pady=5)
        self.capacity_table = self.table(
            self.capacity_tab, ("Offered", "Throughput", "p95", "Misses", "In-flight trend", "Result"), 4)
        self.capacity_table.bind("<<TreeviewSelect>>", self.capacity_click)

    def submit(self, action, callback, label=""):
        if self.busy or self.closed:
            return False
        self.busy = True
        if label:
            self.message.set(label)
        self.sync_controls()

        def work():
            try:
                self.results.put((callback, action(), None))
            except (OSError, RuntimeError, ValueError) as error:
                self.results.put((callback, None, str(error)))

        threading.Thread(target=work, daemon=True).start()
        return True

    def commands(self, commands, callback, label=""):
        return self.submit(lambda: [self.engine.call(line) for line in commands], callback, label)

    def poll(self):
        if self.closed:
            return
        try:
            callback, result, error = self.results.get_nowait()
        except Empty:
            pass
        else:
            self.busy = False
            if error:
                self.pause()
                self.message.set(error)
            else:
                callback(result)
            self.sync_controls()
        self.root.after(25, self.poll)

    def sync_controls(self):
        locked = self.busy or self.playing
        self.scenario_picker.configure(state="disabled" if locked else "readonly")
        at_start = not self.snapshot.get("tick")
        self.policy_picker.configure(state="readonly" if self.backend_ready and at_start and not locked else "disabled")
        self.scale_control.state(["!disabled"] if self.backend_ready and at_start and not locked else ["disabled"])
        self.step_button.state(["!disabled"] if self.backend_ready and not locked else ["disabled"])
        self.reset_button.state(["!disabled"] if self.backend_ready and not self.busy else ["disabled"])
        self.play_button.state(["!disabled"] if self.playing or (self.backend_ready and not self.busy) else ["disabled"])
        self.play_button.configure(text="Pause" if self.playing else "Play")

    def load(self, restart=False):
        if self.busy:
            return
        self.pause()
        name = self.scenario.get()
        policy = POLICIES[self.policy.get()]
        def action():
            if restart:
                self.engine.close()
            return [self.engine.call(line) for line in
                    (f"load scenarios/{SCENARIOS[name]}.ls", f"policy {policy}", "status")]
        def done(results):
            self.scaling.set(name == "Registration outage")
            self.reset_history(results[-1])
        self.submit(action, done, "Loading scenario…")

    def reset_history(self, snapshot):
        self.events.clear()
        self.latest = []
        self.selected_job = self.selected_server = None
        self.comparison = []
        self.rates = []
        self.compare_table.delete(*self.compare_table.get_children())
        self.capacity_table.delete(*self.capacity_table.get_children())
        self.capacity_title.set("Run a capacity sweep for the current server setup.")
        self.capacity_detail.set("")
        self.draw_comparison()
        self.draw_capacity()
        self.inspect_text("Select a request in the flow or timeline.")
        self.backend_ready = True
        self.apply_snapshot(snapshot)
        self.refresh_timeline()
        self.message.set("Ready  ·  Step or play to route requests.")

    def reset(self):
        self.pause()
        self.commands(["reset", "status"], lambda rows: self.reset_history(rows[-1]))

    def set_policy(self):
        self.commands([f"policy {POLICIES[self.policy.get()]}"], lambda _: self.message.set(self.policy.get()))

    def set_scale(self):
        self.commands([f"scale {int(self.scaling.get())} 4 2 5"],
                      lambda _: self.message.set("Scaling enabled." if self.scaling.get() else "Scaling disabled."))

    def pause(self):
        self.playing = False
        if self.play_timer is not None:
            self.root.after_cancel(self.play_timer)
            self.play_timer = None
        self.sync_controls()

    def toggle(self):
        if self.playing:
            self.pause()
        elif not self.busy:
            if self.snapshot.get("completed") == self.snapshot.get("requests"):
                self.message.set("Add a request or load a scenario with pending work.")
                return
            self.playing = True
            self.sync_controls()
            self.step()

    def step(self):
        if not self.backend_ready or self.busy:
            return
        job = self.selected_job
        commands = ["step 1", "status"]
        if job:
            commands.append(f"job {job}")

        def done(rows):
            self.latest = rows[0].get("events", [])
            self.events.extend(self.latest)
            self.apply_snapshot(rows[1])
            self.refresh_timeline()
            self.animate_routes()
            if job and job == self.selected_job:
                self.show_job(rows[2])
            s = self.snapshot
            if s["requests"] and s["completed"] == s["requests"]:
                self.pause()
                self.message.set("All requests complete.")
            elif self.playing:
                interval = {"Slow": 1150, "Normal": 650, "Fast": 280}[self.delay.get()]
                self.play_timer = self.root.after(interval, self.play_next)
            else:
                self.message.set("Paused.")
        self.commands(commands, done)

    def play_next(self):
        self.play_timer = None
        if self.playing:
            self.step()

    def apply_snapshot(self, snapshot):
        self.snapshot = snapshot
        self.tick_text.set(f"Tick {snapshot['tick']:02}")
        self.summary.set(f"{snapshot['inflight']} in flight     /     {snapshot['waiting']} waiting"
                         f"     /     {snapshot['completed']} of {snapshot['requests']} complete")
        self.draw_flow()

    def draw_flow(self):
        c = self.flow
        c.delete("all")
        width = max(480, c.winfo_width())
        start, lane_x = 120, max(230, width // 3)
        servers = self.snapshot.get("servers", [])
        c.configure(scrollregion=(0, 0, width, max(c.winfo_height(), 55 + 90 * len(servers))))
        c.create_text(19, 20, text="INCOMING", fill=PALE, anchor="w", font=(FONT, 10, "bold"))
        c.create_text(lane_x + 12, 20, text="SERVER POOL", fill=PALE, anchor="w", font=(FONT, 10, "bold"))
        c.create_line(start, 55, start, max(65, len(servers) * 90 - 13), fill=GRID, width=2)
        self.routes = {}
        pending = self.snapshot.get("pending", [])
        arrivals = [e["job"] for e in self.latest if e["kind"] == "arrival"]
        ids = list(dict.fromkeys(pending + arrivals))
        for index, job in enumerate(ids[:8]):
            self.chip(c, 20, 52 + index * 26, job)
        if len(ids) > 8:
            c.create_text(20, 264, text=f"+{len(ids) - 8} more", fill=PALE, anchor="w")
        if not ids:
            c.create_text(19, 62, text="Waiting for arrivals", fill=PALE, anchor="w", font=(FONT, 9))
        for index, server in enumerate(servers):
            number = server["id"]
            y = 44 + 90 * index
            center = y + 35
            state, color = (("ACTIVE", MINT), ("STANDBY", AMBER), ("FAILED", RED))[server["state"]]
            selected = self.selected_server == number
            self.routes[number] = (start, lane_x, center)
            c.create_line(start, center, lane_x, center, fill=color if selected else GRID,
                          width=2, arrow="last")
            tag = f"server-{number}"
            c.create_rectangle(lane_x, y, width - 16, y + 75, fill=PANEL,
                               outline=color if selected else GRID, tags=(tag,))
            c.create_text(lane_x + 12, y + 14, text=f"Server {number:02}", fill=WHITE,
                          font=(FONT, 11, "bold"), anchor="w", tags=(tag,))
            c.create_text(lane_x + 94, y + 14, text=state, fill=color,
                          font=(FONT, 9, "bold"), anchor="w", tags=(tag,))
            c.create_text(lane_x + 12, y + 35,
                          text=f"{server['capacity']} work/tick   ·   {server['backlog_work']} remaining",
                          fill=PALE, anchor="w", font=(FONT, 9), tags=(tag,))
            usage = server["capacity_utilization"]
            meter = min(115, max(55, (width - lane_x) // 4))
            right = width - 31
            c.create_rectangle(right - meter, y + 21, right, y + 25, fill=GRID, outline="", tags=(tag,))
            if usage:
                c.create_rectangle(right - meter, y + 21, right - meter + meter * usage,
                                   y + 25, fill=color, outline="", tags=(tag,))
            c.create_text(right, y + 13, text="— used" if usage is None else f"{usage:.0%} used",
                          anchor="e", fill=PALE, font=(FONT, 8), tags=(tag,))
            c.tag_bind(tag, "<Button-1>", lambda _, sid=number: self.pick_server(sid))
            x = lane_x + 12
            if server["running"]:
                self.chip(c, x, y + 49, server["running"], MINT)
                x += 58
            queue = server["queue"]
            visible = max(0, (width - x - 70) // 49)
            for job in queue[:visible]:
                self.chip(c, x, y + 49, job)
                x += 49
            if len(queue) > visible:
                c.create_text(x, y + 58, text=f"+{len(queue) - visible} queued", fill=PALE,
                              anchor="w", font=(FONT, 8))
            if not queue and not server["running"]:
                c.create_text(x, y + 58, text="Queue empty", fill=PALE, anchor="w", font=(FONT, 9))

    def chip(self, canvas, x, y, job, color=PALE):
        tag = f"job-{job}"
        border = MINT if job == self.selected_job else GRID
        canvas.create_rectangle(x, y, x + 45, y + 19, fill=NAVY, outline=border, tags=(tag,))
        canvas.create_text(x + 22, y + 9, text=f"#{job}", fill=color,
                           font=("Consolas", 9, "bold"), tags=(tag,))
        canvas.tag_bind(tag, "<Button-1>", lambda _, jid=job: self.lookup(jid))

    def animate_routes(self):
        c = self.flow
        sources = {e["job"]: e["server"] for e in self.latest if e["kind"] == "redistribute"}
        for index, event in enumerate([e for e in self.latest if e["kind"] == "assign"][:12]):
            job, server = event["job"], event["server"]
            if server not in self.routes:
                continue
            left, right, y = self.routes[server]
            source = self.routes.get(sources.get(job))
            nodes = [(left - 25, y), (right - 5, y)]
            color = MINT
            if source:
                nodes = [(source[1] - 5, source[2]), (left + 16, source[2]),
                         (left + 16, y), (right - 5, y)]
                color = AMBER
            self.root.after(index * 14, lambda points=nodes, fill=color: self.route_pulse(points, fill))

    def route_pulse(self, nodes, color):
        c = self.flow
        tick = self.snapshot.get("tick")
        path = [coord for point in nodes for coord in point]
        line = c.create_line(*path, fill=color, width=2, dash=(4, 4))
        dot = c.create_oval(0, 0, 0, 0, fill=color, outline="")
        def frame(number):
            if self.closed or not c.type(dot) or self.snapshot.get("tick") != tick:
                return
            if number == 12:
                c.delete(dot, line)
                return
            progress = number / 12 * (len(nodes) - 1)
            i = int(progress)
            a, b = nodes[i], nodes[i + 1]
            fraction = progress - i
            x, y = (a[n] + (b[n] - a[n]) * fraction for n in range(2))
            c.coords(dot, x - 4, y - 4, x + 4, y + 4)
            self.root.after(17, lambda: frame(number + 1))
        frame(0)

    def refresh_timeline(self):
        self.timeline.delete(*self.timeline.get_children())
        matches = ((index, event) for index, event in enumerate(self.events)
                   if self.selected_server is None or event["server"] == self.selected_server)
        for index, event in list(matches)[-250:]:
            self.timeline.insert("", "end", iid=str(index), values=(
                event["tick"], event["kind"].replace("_", " ").title(),
                f"#{event['job']}" if event["job"] else "—",
                f"{event['server']:02}" if event["server"] else "—"))
        self.timeline.yview_moveto(1)

    def pick_server(self, server):
        self.selected_server = server
        self.draw_flow()
        self.refresh_timeline()

    def timeline_click(self, _):
        selected = self.timeline.selection()
        if selected:
            job = self.events[int(selected[0])]["job"]
            if job:
                self.lookup(job)

    def lookup(self, job=None):
        try:
            job = int(self.job_id.get()) if job is None else job
            if job < 1 or job > self.snapshot.get("requests", 0):
                raise ValueError
        except ValueError:
            self.message.set("Enter an existing request ID.")
            return
        def done(rows):
            self.selected_job = job
            self.job_id.set(str(job))
            self.show_job(rows[0])
            self.draw_flow()
        self.commands([f"job {job}"], done)

    def inspect_text(self, text):
        self.inspector.configure(state="normal")
        self.inspector.delete("1.0", "end")
        self.inspector.insert("1.0", text)
        self.inspector.configure(state="disabled")

    def show_job(self, job):
        states = ("Scheduled", "Pending", "Queued", "Running", "Complete")
        priorities = ("Low", "Medium", "High")
        timing = lambda value: "—" if value < 0 else str(value)
        lines = [f"Request #{job['id']}  ·  {states[job['state']]}",
                 f"Server  {job['server'] or '—'}",
                 f"Priority  {priorities[job['priority']]} → {priorities[job['effective']]}",
                 f"Work  {job['remaining']} of {job['work']} remaining",
                 f"Arrival  {job['arrival']}   First service  {timing(job['first'])}",
                 f"Wait  {job['wait']}   Completion  {timing(job['finish'])}", "", "Assignment history"]
        for event in self.events:
            if event["job"] != job["id"]:
                continue
            if event["kind"] == "assign":
                lines.append(f"t{event['tick']} → Server {event['server']}: {event['reason']}")
            elif event["kind"] == "redistribute":
                lines.append(f"t{event['tick']} released from server {event['server']} "
                             f"with {event['remaining']} units left")
        self.inspect_text("\n".join(lines))

    def add_request(self):
        self.pause()
        if self.busy or not self.backend_ready:
            return
        work = simpledialog.askinteger("Add request", "Work units", minvalue=1, maxvalue=1000000)
        if work is None:
            return
        priority = simpledialog.askinteger("Request priority", "0 low · 1 medium · 2 high",
                                           minvalue=0, maxvalue=2)
        if priority is not None:
            tick = self.snapshot["tick"]
            self.commands([f"add {tick} {work} {priority}", "status"],
                          lambda rows: self.scheduled(rows[-1], tick))

    def scheduled(self, snapshot, tick):
        self.apply_snapshot(snapshot)
        self.message.set(f"Scheduled for tick {tick}. Select Step to apply.")

    def incident(self, kind):
        self.pause()
        if not self.selected_server:
            self.message.set("Select a server lane first.")
            return
        if self.busy:
            self.message.set("Wait for the current tick to finish, then retry.")
            return
        tick = self.snapshot["tick"]
        self.commands([f"{kind} {tick} {self.selected_server}"],
                      lambda _: self.message.set(f"{kind.title()} scheduled for tick {tick}. Select Step to apply."))

    def numbers(self, *variables):
        try:
            values = tuple(int(var.get()) for var in variables)
            if any(value < 1 or value > 10000 for value in values):
                raise ValueError
            return values
        except ValueError:
            self.message.set("Use whole numbers from 1 to 10,000.")
            return None

    def compare(self):
        self.pause()
        values = self.numbers(self.window)
        if values:
            self.commands([f"compare {values[0]}"], lambda rows: self.show_comparison(rows[0]),
                          "Comparing all four policies…")

    def show_comparison(self, data):
        self.comparison = data["rows"]
        self.compare_table.delete(*self.compare_table.get_children())
        for row in self.comparison:
            self.compare_table.insert("", "end", values=(POLICY_NAMES[row["policy"]], row["status"],
                f"{row['throughput']:.2f}", row["peak_waiting"], row["deadline_misses"], row["window_active_ticks"]))
        self.draw_comparison()
        self.message.set(f"Four policy replays complete  ·  {data['window']} observation ticks")

    def draw_comparison(self):
        c = self.compare_canvas
        c.delete("all")
        if not self.comparison:
            c.create_text(20, 22, anchor="w", fill=MUTED, text="Run a comparison to see policy results.")
            return
        width = c.winfo_width()
        for index, (key, title, color) in enumerate((
                ("p95", "p95 turnaround (ticks)", BLUE),
                ("high_response", "High-priority first service (ticks)", "#188977"))):
            x = 16 + index * (width // 2)
            length = max(35, width // 2 - 185)
            c.create_text(x, 22, text=title, fill=INK, anchor="w", font=(FONT, 11, "bold"))
            scale = max(1, *(row[key] or 0 for row in self.comparison))
            for i, row in enumerate(self.comparison):
                y = 55 + 35 * i
                label = row["policy"].title()
                c.create_text(x, y, text=label, anchor="w", fill=MUTED, font=(FONT, 9))
                value = row[key]
                if value is not None:
                    end = x + 80 + length * value / scale
                    c.create_rectangle(x + 80, y - 6, end, y + 6, fill=color, outline="")
                    c.create_text(end + 5, y, text=f"{value:g}", anchor="w", fill=INK)
                else:
                    c.create_text(x + 80, y, text="—", anchor="w", fill=MUTED)

    def export(self):
        self.pause()
        values = self.numbers(self.window)
        if not values or self.busy:
            return
        path = filedialog.asksaveasfilename(defaultextension=".csv", filetypes=[("CSV", "*.csv")])
        if path:
            def action():
                result = self.engine.call(f"compare {values[0]}")
                rows = result["rows"]
                with open(path, "w", encoding="utf-8", newline="") as file:
                    writer = csv.DictWriter(file, fieldnames=list(rows[0]))
                    writer.writeheader()
                    writer.writerows(rows)
            self.submit(action, lambda _: self.message.set(f"Saved {Path(path).name}"), "Exporting comparison…")

    def benchmark(self):
        self.pause()
        values = self.numbers(self.max_rate, self.bench_window, self.target)
        if not values:
            return
        rate, window, target = values
        if window < 20 or window % 2 or rate * window > 10000:
            self.message.set("Use an even window of at least 20 ticks and at most 10,000 requests per trial.")
            return
        self.commands([f"benchmark {rate} {window} {target}"],
                      lambda rows: self.show_capacity(rows[0]), "Running capacity sweep…")

    def show_capacity(self, data):
        self.rates, self.threshold = data["rates"], data["target"]
        highest = data["highest_passing_rate"]
        title = f"Highest passing load  ·  {highest} requests / tick" if highest else "No tested rate passed"
        self.capacity_title.set(title)
        self.capacity_table.delete(*self.capacity_table.get_children())
        for index, row in enumerate(self.rates):
            self.capacity_table.insert("", "end", iid=str(index), values=(
                row["arrival_rate"], f"{row['throughput']:.2f}", row["p95"] if row["p95"] is not None else "—",
                row["deadline_misses"], f"{row['preceding_inflight']:.1f} → {row['final_inflight']:.1f}",
                "Pass" if row["passed"] else "Fail"))
        self.capacity_table.selection_set(str(highest - 1 if highest else 0))
        self.message.set("Capacity sweep complete.")

    def capacity_click(self, _):
        selection = self.capacity_table.selection()
        self.draw_capacity()
        if selection:
            row = self.rates[int(selection[0])]
            reasons = []
            if row["p95"] is None or row["p95"] > self.threshold:
                reasons.append("p95 target missed or unavailable")
            if row["deadline_misses"] * 100 > row["cohort"]:
                reasons.append("deadline miss rate exceeds 1%")
            if row["final_inflight"] > row["preceding_inflight"] + 1:
                reasons.append("in-flight backlog grew")
            self.capacity_detail.set("  ·  ".join(reasons) or "Latency, deadlines, and backlog met the thresholds.")

    def draw_capacity(self):
        c = self.capacity_canvas
        c.delete("all")
        if not self.rates:
            return
        width, height = c.winfo_width(), max(100, c.winfo_height())
        selection = self.capacity_table.selection()
        chosen = int(selection[0]) if selection else None
        for index, (key, title, color) in enumerate((
                ("throughput", "Successful throughput (requests / tick)", BLUE),
                ("p95", "p95 turnaround (ticks)", "#188977"))):
            start, end = 43 + index * width / 2, (index + 1) * width / 2 - 22
            top, bottom = 43, height - 34
            maximum = max(1, self.threshold if index else 0, *(row[key] or 0 for row in self.rates))
            c.create_text(start, 19, text=title, anchor="w", fill=INK, font=(FONT, 10, "bold"))
            for step in range(5):
                y = bottom - (bottom - top) * step / 4
                c.create_line(start, y, end, y, fill=PAPER)
                c.create_text(start - 5, y, text=f"{maximum * step / 4:g}", anchor="e", fill=MUTED)
            if index:
                y = bottom - (bottom - top) * self.threshold / maximum
                c.create_line(start, y, end, y, fill="#b36832", dash=(5, 3))
                c.create_text(end, y - 7, text=f"Target {self.threshold}", anchor="e", fill="#8c4c22")
            previous = None
            for i, row in enumerate(self.rates):
                x = start + (end - start) * (i + 0.5) / len(self.rates)
                if i in (0, len(self.rates) - 1) or len(self.rates) <= 10:
                    c.create_text(x, bottom + 13, text=row["arrival_rate"], fill=MUTED)
                if row[key] is None:
                    previous = None
                    continue
                y = bottom - (bottom - top) * row[key] / maximum
                if previous:
                    c.create_line(*previous, x, y, fill=color, width=2)
                previous = x, y
                size = 6 if i == chosen else 4
                dot = c.create_oval(x-size, y-size, x+size, y+size, fill=color, outline=WHITE)
                c.tag_bind(dot, "<Button-1>", lambda _, rate=i: self.select_rate(rate))
            c.create_text((start + end) / 2, height - 5, text="Offered requests / tick",
                          fill=MUTED, font=(FONT, 8))

    def select_rate(self, index):
        self.capacity_table.selection_set(str(index))
        self.capacity_table.see(str(index))

    def close(self):
        self.closed = True
        if self.engine.process and self.engine.process.poll() is None:
            self.engine.process.terminate()
        if not self.busy:
            self.engine.close()
        self.root.destroy()


if __name__ == "__main__":
    root = tk.Tk()
    Dashboard(root)
    root.mainloop()
