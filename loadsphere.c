#include <stdio.h>
#include <stdlib.h>
#include <stdint.h>
#include <string.h>
#include <inttypes.h>

enum { MAX_SERVERS = 64, MAX_REQUESTS = 10000, MAX_TICK = 1000000 };
enum { ACTIVE, STANDBY, FAILED };
enum { RR, LEAST, WEIGHTED, ADAPTIVE };
enum { FUTURE, PENDING, QUEUED, RUNNING, DONE };
enum { ARRIVE, FAIL, RECOVER };

typedef struct {
    int arrival, priority, work, left, wait, first, finish, state, server, next;
} Request;

typedef struct {
    int speed, state, running, head, tail, count, idle, busy, active;
    int64_t processed;
} Server;

typedef struct { int tick, kind, id; } Event;

typedef struct {
    int arrivals, inflight, waiting, peak_inflight, peak_waiting;
    int64_t work, inflight_sum, waiting_sum;
} Metrics;

typedef struct {
    Server initial[MAX_SERVERS + 1], servers[MAX_SERVERS + 1];
    Request jobs[MAX_REQUESTS + 1];
    Event events[MAX_REQUESTS * 2];
    int pending[MAX_REQUESTS], priority_heap[MAX_REQUESTS];
    int server_heap[MAX_SERVERS + 1], position[MAX_SERVERS + 1];
    int head, pending_count, priority_count, heap_count;
    int ns, nj, ne, tick, policy, cursor, scaling, high, up, down, hot, completed;
    int trace;
    Metrics metrics;
} Simulation;

static Simulation live, replay, loaded;
static const char *policies[] = {"rr", "least", "weighted", "adaptive"};
static int machine_mode, capture_events, event_count;

static void log_event(const Simulation *s, const char *name, int job, int server)
{
    if (capture_events) {
        printf("%s{\"tick\":%d,\"kind\":\"%s\",\"job\":%d,\"server\":%d",
            event_count++ ? "," : "", s->tick, name, job, server);
        if (job) printf(",\"remaining\":%d", s->jobs[job].left);
        if (strcmp(name, "assign") == 0) {
            const char *reasons[] = {"Next active server in rotation", "Fewest unfinished requests",
                "Earliest projected finish", "Earliest projected finish in priority order"};
            printf(",\"reason\":\"%s\"", reasons[s->policy]);
        }
        putchar('}');
    }
    if (s->trace)
        printf("event %d %s job=%d server=%d\n", s->tick, name, job, server);
}

static int effective(const Request *r)
{
    int value = r->priority + r->wait / 5;
    return value > 2 ? 2 : value;
}

static int precedes(const Simulation *s, int a, int b)
{
    const Request *x = &s->jobs[a], *y = &s->jobs[b];
    if (effective(x) != effective(y)) return effective(x) > effective(y);
    if (x->arrival != y->arrival) return x->arrival < y->arrival;
    return a < b;
}

static void enqueue(Simulation *s, int id)
{
    int index = (s->head + s->pending_count) % MAX_REQUESTS;
    s->pending[index] = id;
    ++s->pending_count;
    s->jobs[id].state = PENDING;
    s->jobs[id].server = 0;
}

static void push_priority(Simulation *s, int id)
{
    int index = s->priority_count++;
    while (index > 0) {
        int parent = (index - 1) / 2;
        if (!precedes(s, id, s->priority_heap[parent])) break;
        s->priority_heap[index] = s->priority_heap[parent];
        index = parent;
    }
    s->priority_heap[index] = id;
}

static int pop_priority(Simulation *s)
{
    int result = s->priority_heap[0];
    int last = s->priority_heap[--s->priority_count];
    int index = 0;
    while (index * 2 + 1 < s->priority_count) {
        int child = index * 2 + 1;
        if (child + 1 < s->priority_count &&
            precedes(s, s->priority_heap[child + 1], s->priority_heap[child])) ++child;
        if (!precedes(s, s->priority_heap[child], last)) break;
        s->priority_heap[index] = s->priority_heap[child];
        index = child;
    }
    s->priority_heap[index] = last;
    return result;
}

static int lighter(const Simulation *s, int a, int b)
{
    return s->servers[a].count < s->servers[b].count ||
        (s->servers[a].count == s->servers[b].count && a < b);
}

static void sift_server(Simulation *s, int index)
{
    int id = s->server_heap[index];
    while (index * 2 <= s->heap_count) {
        int child = index * 2;
        if (child < s->heap_count &&
            lighter(s, s->server_heap[child + 1], s->server_heap[child])) ++child;
        if (!lighter(s, s->server_heap[child], id)) break;
        s->server_heap[index] = s->server_heap[child];
        s->position[s->server_heap[index]] = index;
        index = child;
    }
    s->server_heap[index] = id;
    s->position[id] = index;
}

static void link_job(Simulation *s, Server *v, int id)
{
    Request *r = &s->jobs[id];
    r->next = 0;
    if (s->policy != ADAPTIVE) {
        if (v->tail) s->jobs[v->tail].next = id;
        else v->head = id;
        v->tail = id;
        return;
    }
    int *link = &v->head;
    while (*link && !precedes(s, id, *link)) link = &s->jobs[*link].next;
    r->next = *link;
    *link = id;
    if (!r->next) v->tail = id;
}

static int ticks(int work, int speed)
{
    return (work + speed - 1) / speed;
}

static int choose(Simulation *s, int id)
{
    if (!s->heap_count) return 0;
    if (s->policy == LEAST) return s->server_heap[1];
    if (s->policy == RR) {
        do { s->cursor = s->cursor % s->ns + 1; }
        while (s->servers[s->cursor].state != ACTIVE);
        return s->cursor;
    }
    int best = 0;
    int64_t best_score = INT64_MAX;
    for (int i = 1; i <= s->ns; ++i) {
        Server *v = &s->servers[i];
        if (v->state != ACTIVE) continue;
        int64_t score = ticks(s->jobs[id].left, v->speed);
        if (v->running) score += ticks(s->jobs[v->running].left, v->speed);
        for (int j = v->head; j; j = s->jobs[j].next) {
            if (s->policy == ADAPTIVE && precedes(s, id, j)) break;
            score += ticks(s->jobs[j].left, v->speed);
        }
        if (score < best_score) {
            best = i;
            best_score = score;
        }
    }
    return best;
}

static void incident(Simulation *s, int kind, int id)
{
    Server *v = &s->servers[id];
    if (kind == RECOVER) {
        if (v->state == FAILED) {
            v->state = ACTIVE;
            v->idle = 0;
            log_event(s, "recover", 0, id);
        }
        return;
    }
    if (v->state == FAILED) return;
    log_event(s, "fail", 0, id);
    if (v->running) {
        enqueue(s, v->running);
        log_event(s, "redistribute", v->running, id);
    }
    for (int j = v->head; j; j = s->jobs[j].next) {
        enqueue(s, j);
        log_event(s, "redistribute", j, id);
    }
    v->state = FAILED;
    v->running = v->head = v->tail = v->count = v->idle = 0;
}

static void scale(Simulation *s)
{
    if (!s->scaling) return;
    int active = 0, capacity = 0, standby = 0, idle = 0;
    int64_t work = 0;
    for (int j = 1; j <= s->nj; ++j)
        if (s->jobs[j].state >= PENDING && s->jobs[j].state < DONE)
            work += s->jobs[j].left;
    for (int i = 1; i <= s->ns; ++i) {
        Server *v = &s->servers[i];
        if (v->state == ACTIVE) {
            ++active;
            capacity += v->speed;
            if (!idle && !v->count && v->idle >= s->down) idle = i;
        }
        if (!standby && v->state == STANDBY) standby = i;
    }
    s->hot = work > (int64_t)s->high * capacity ? s->hot + 1 : 0;
    if (standby && ((!active && work) || s->hot >= s->up)) {
        s->servers[standby].state = ACTIVE;
        s->servers[standby].idle = s->hot = 0;
        log_event(s, "scale_up", 0, standby);
    } else if (active > 1 && idle && work <= (int64_t)s->high * capacity) {
        s->servers[idle].state = STANDBY;
        log_event(s, "scale_down", 0, idle);
    }
}

static void step(Simulation *s)
{
    for (int i = 0; i < s->ne; ++i) {
        Event e = s->events[i];
        if (e.tick == s->tick && e.kind != ARRIVE) incident(s, e.kind, e.id);
    }
    for (int i = 0; i < s->ne; ++i) {
        Event e = s->events[i];
        if (e.tick == s->tick && e.kind == ARRIVE) {
            ++s->metrics.arrivals;
            s->metrics.work += s->jobs[e.id].work;
            enqueue(s, e.id);
            log_event(s, "arrival", e.id, 0);
        }
    }
    scale(s);
    s->heap_count = 0;
    for (int i = 1; i <= s->ns; ++i) {
        Server *v = &s->servers[i];
        if (v->state != ACTIVE) continue;
        s->server_heap[++s->heap_count] = i;
        s->position[i] = s->heap_count;
        if (s->policy == ADAPTIVE) {
            int j = v->head;
            v->head = v->tail = 0;
            while (j) {
                int next = s->jobs[j].next;
                link_job(s, v, j);
                j = next;
            }
        }
    }
    for (int i = s->heap_count / 2; i > 0; --i) sift_server(s, i);
    if (s->heap_count && s->policy == ADAPTIVE) {
        while (s->pending_count) {
            push_priority(s, s->pending[s->head]);
            s->head = (s->head + 1) % MAX_REQUESTS;
            --s->pending_count;
        }
    }
    while (s->heap_count && (s->pending_count || s->priority_count)) {
        int j;
        if (s->policy == ADAPTIVE) j = pop_priority(s);
        else {
            j = s->pending[s->head];
            s->head = (s->head + 1) % MAX_REQUESTS;
            --s->pending_count;
        }
        int i = choose(s, j);
        link_job(s, &s->servers[i], j);
        s->jobs[j].state = QUEUED;
        s->jobs[j].server = i;
        ++s->servers[i].count;
        if (s->policy == LEAST) sift_server(s, s->position[i]);
        log_event(s, "assign", j, i);
    }
    for (int i = 1; i <= s->ns; ++i) {
        Server *v = &s->servers[i];
        if (v->state != ACTIVE) continue;
        ++v->active;
        if (!v->running && v->head) {
            v->running = v->head;
            v->head = s->jobs[v->head].next;
            if (!v->head) v->tail = 0;
            Request *r = &s->jobs[v->running];
            if (r->first < 0) r->first = s->tick;
            r->state = RUNNING;
            log_event(s, "start", v->running, i);
        }
        if (!v->running) {
            ++v->idle;
            continue;
        }
        v->idle = 0;
        ++v->busy;
        Request *r = &s->jobs[v->running];
        int processed = r->left < v->speed ? r->left : v->speed;
        r->left -= processed;
        v->processed += processed;
        if (r->left <= 0) {
            r->left = 0;
            r->finish = s->tick + 1;
            r->state = DONE;
            log_event(s, "complete", v->running, i);
            v->running = 0;
            --v->count;
            ++s->completed;
        }
    }
    Metrics *m = &s->metrics;
    m->waiting = 0;
    for (int j = 1; j <= s->nj; ++j) {
        if (s->jobs[j].state == PENDING || s->jobs[j].state == QUEUED) {
            ++s->jobs[j].wait;
            ++m->waiting;
        }
    }
    m->inflight = m->arrivals - s->completed;
    m->waiting_sum += m->waiting;
    m->inflight_sum += m->inflight;
    if (m->waiting > m->peak_waiting) m->peak_waiting = m->waiting;
    if (m->inflight > m->peak_inflight) m->peak_inflight = m->inflight;
    ++s->tick;
}

static void reset(Simulation *s)
{
    s->metrics = (Metrics){0};
    memcpy(s->servers, s->initial, sizeof s->servers);
    for (int i = 1; i <= s->nj; ++i) {
        Request *r = &s->jobs[i];
        r->left = r->work;
        r->first = r->finish = -1;
        r->state = FUTURE;
        r->wait = r->server = r->next = 0;
    }
    s->head = s->pending_count = s->priority_count = 0;
    s->tick = s->cursor = s->hot = s->completed = 0;
}

static void clear(Simulation *s)
{
    memset(s, 0, sizeof *s);
    s->scaling = 1;
    s->high = 4;
    s->up = 2;
    s->down = 5;
}

static int server(Simulation *s, int speed, int state)
{
    if (s->tick || s->ns == MAX_SERVERS || speed < 1 || speed > MAX_TICK ||
        state < ACTIVE || state > FAILED) return 0;
    int i = ++s->ns;
    s->initial[i].speed = speed;
    s->initial[i].state = state;
    s->servers[i] = s->initial[i];
    return 1;
}

static int add_event(Simulation *s, int tick, int kind, int id)
{
    if (tick < s->tick || tick >= MAX_TICK ||
        s->ne == (int)(sizeof s->events / sizeof *s->events)) return 0;
    s->events[s->ne++] = (Event){tick, kind, id};
    return 1;
}

static int request(Simulation *s, int tick, int work, int priority)
{
    if (work < 1 || work > MAX_TICK || priority < 0 || priority > 2 ||
        s->nj == MAX_REQUESTS || !add_event(s, tick, ARRIVE, s->nj + 1)) return 0;
    s->jobs[++s->nj] = (Request){.arrival = tick, .priority = priority, .work = work,
        .left = work, .first = -1, .finish = -1};
    return 1;
}

static int blocked(const Simulation *s)
{
    for (int i = 1; i <= s->ns; ++i)
        if (s->servers[i].state == ACTIVE ||
            (s->scaling && s->servers[i].state == STANDBY)) return 0;
    for (int i = 0; i < s->ne; ++i)
        if (s->events[i].tick >= s->tick && s->events[i].kind == RECOVER) return 0;
    return 1;
}

static const char *run(Simulation *s)
{
    while (s->completed < s->nj && s->tick < MAX_TICK) {
        if (blocked(s)) return "blocked";
        step(s);
    }
    return s->completed == s->nj ? "complete" : "tick_limit";
}

static void utilization(FILE *out, int64_t used, int64_t available, const char *empty)
{
    if (available) fprintf(out, "%.6f", (double)used / available);
    else fputs(empty, out);
}

static void pool_work(const Simulation *s, int64_t *used, int64_t *available)
{
    *used = *available = 0;
    for (int i = 1; i <= s->ns; ++i) {
        *used += s->servers[i].processed;
        *available += (int64_t)s->servers[i].active * s->servers[i].speed;
    }
}

static void snapshot(const Simulation *s)
{
    const Metrics *m = &s->metrics;
    printf("{\"ok\":true,\"tick\":%d,\"completed\":%d,\"requests\":%d,"
           "\"arrivals\":%d,\"offered_work\":%" PRId64 ",\"inflight\":%d,\"waiting\":%d,"
           "\"peak_inflight\":%d,\"peak_waiting\":%d",
        s->tick, s->completed, s->nj, m->arrivals, m->work, m->inflight, m->waiting,
        m->peak_inflight, m->peak_waiting);
    const char *keys[] = {"arrival_rate", "work_rate", "throughput", "mean_inflight", "mean_waiting"};
    int64_t values[] = {m->arrivals, m->work, s->completed, m->inflight_sum, m->waiting_sum};
    for (int i = 0; i < 5; ++i) {
        printf(",\"%s\":", keys[i]);
        utilization(stdout, values[i], s->tick, "null");
    }
    int64_t used, available;
    pool_work(s, &used, &available);
    printf(",\"processed_work\":%" PRId64 ",\"available_work\":%" PRId64
           ",\"capacity_utilization\":", used, available);
    utilization(stdout, used, available, "null");
    printf(",\"pending\":[");
    for (int i = 0; i < s->pending_count; ++i)
        printf("%s%d", i ? "," : "", s->pending[(s->head + i) % MAX_REQUESTS]);
    printf("],\"servers\":[");
    for (int i = 1; i <= s->ns; ++i) {
        const Server *v = &s->servers[i];
        int64_t capacity = (int64_t)v->active * v->speed;
        printf("%s{\"id\":%d,\"state\":%d,\"capacity\":%d,\"running\":%d,"
               "\"busy_ticks\":%d,\"active_ticks\":%d,\"processed_work\":%" PRId64
               ",\"available_work\":%" PRId64 ",\"busy_utilization\":",
            i == 1 ? "" : ",", i, v->state, v->speed, v->running, v->busy, v->active,
            v->processed, capacity);
        utilization(stdout, v->busy, v->active, "null");
        printf(",\"capacity_utilization\":");
        utilization(stdout, v->processed, capacity, "null");
        int64_t backlog = v->running ? s->jobs[v->running].left : 0;
        for (int j = v->head; j; j = s->jobs[j].next) backlog += s->jobs[j].left;
        printf(",\"backlog_work\":%" PRId64 ",\"queue\":[", backlog);
        for (int j = v->head; j; j = s->jobs[j].next)
            printf("%s%d", j == v->head ? "" : ",", j);
        printf("]}");
    }
    puts("]}");
}

static int configure(Simulation *s, const char *line)
{
    int a, b, c, d;
    char extra;
    if (sscanf(line, "server %d %d %c", &a, &b, &extra) == 2) return server(s, a, b);
    if (sscanf(line, "add %d %d %d %c", &a, &b, &c, &extra) == 3)
        return request(s, a, b, c);
    if (sscanf(line, "fail %d %d %c", &a, &b, &extra) == 2)
        return b > 0 && b <= s->ns && add_event(s, a, FAIL, b);
    if (sscanf(line, "recover %d %d %c", &a, &b, &extra) == 2)
        return b > 0 && b <= s->ns && add_event(s, a, RECOVER, b);
    if (sscanf(line, "scale %d %d %d %d %c", &a, &b, &c, &d, &extra) == 4 &&
        !s->tick && a >= 0 && a <= 1 && b > 0 && c > 0 && d > 0) {
        s->scaling = a;
        s->high = b;
        s->up = c;
        s->down = d;
        return 1;
    }
    return 0;
}

static int save(const Simulation *s, const char *path)
{
    FILE *file = fopen(path, "w");
    if (!file) return 0;
    fprintf(file, "LOADSPHERE 1\nscale %d %d %d %d\n", s->scaling, s->high, s->up, s->down);
    for (int i = 1; i <= s->ns; ++i)
        fprintf(file, "server %d %d\n", s->initial[i].speed, s->initial[i].state);
    for (int i = 0; i < s->ne; ++i) {
        Event e = s->events[i];
        const Request *r = &s->jobs[e.id];
        if (e.kind == ARRIVE) fprintf(file, "add %d %d %d\n", e.tick, r->work, r->priority);
        else fprintf(file, "%s %d %d\n", e.kind == FAIL ? "fail" : "recover", e.tick, e.id);
    }
    int ok = !ferror(file);
    return fclose(file) == 0 && ok;
}

static int load(Simulation *s, const char *path)
{
    FILE *file = fopen(path, "r");
    if (!file) return 0;
    char line[512];
    clear(&loaded);
    int ok = fgets(line, sizeof line, file) && strcmp(line, "LOADSPHERE 1\n") == 0;
    while (ok && fgets(line, sizeof line, file)) {
        if (!strchr(line, '\n') && !feof(file)) ok = 0;
        else if (line[0] != '#' && line[0] != '\n') ok = configure(&loaded, line);
    }
    ok = ok && !ferror(file);
    fclose(file);
    if (ok) {
        loaded.policy = s->policy;
        loaded.trace = s->trace;
        *s = loaded;
    }
    return ok;
}

static void average(FILE *out, int64_t sum, int count)
{
    if (count) fprintf(out, "%.6f", (double)sum / count);
}

typedef struct {
    int p50, p95, p99, samples, arrivals, misses, unresolved;
} Latency;

static int compare_times(const void *a, const void *b)
{
    int x = *(const int *)a, y = *(const int *)b;
    return (x > y) - (x < y);
}

static Latency measure_latency(const Simulation *s, int first, int end, int deadline)
{
    int times[MAX_REQUESTS];
    Latency result = {0};
    for (int i = 1; i <= s->nj; ++i) {
        const Request *r = &s->jobs[i];
        if (r->arrival < first || r->arrival >= end) continue;
        ++result.arrivals;
        if (r->finish >= 0) {
            int duration = r->finish - r->arrival;
            times[result.samples++] = duration;
            result.misses += duration > deadline;
        } else if (s->tick >= r->arrival + deadline || blocked(s)) {
            ++result.misses;
        } else {
            ++result.unresolved;
        }
    }
    int n = result.samples;
    if (n) {
        qsort(times, (size_t)n, sizeof *times, compare_times);
        result.p50 = times[(50 * n + 99) / 100 - 1];
        result.p95 = times[(95 * n + 99) / 100 - 1];
        result.p99 = times[(99 * n + 99) / 100 - 1];
    }
    return result;
}

static int benchmark(const Simulation *s, int max_rate, int window, int target)
{
    if (!s->ns || window < 20 || window % 2 || max_rate < 1 ||
        max_rate > MAX_REQUESTS / window || target < 1 || target > MAX_TICK - window)
        return 0;
    const int work[] = {2, 2, 1, 8};
    const int priority[] = {1, 1, 2, 0};
    int middle = window / 2, split = middle + middle / 2, highest = 0;
    printf("{\"ok\":true,\"policy\":\"%s\",\"window\":%d,\"target\":%d,\"rates\":[",
        policies[s->policy], window, target);
    for (int rate = 1; rate <= max_rate; ++rate) {
        clear(&replay);
        replay.ns = s->ns;
        memcpy(replay.initial, s->initial, sizeof replay.initial);
        replay.policy = s->policy;
        replay.scaling = s->scaling;
        replay.high = s->high;
        replay.up = s->up;
        replay.down = s->down;
        reset(&replay);
        for (int j = 0; j < rate * window; ++j)
            request(&replay, j / rate, work[j % 4], priority[j % 4]);

        while (replay.tick < middle) step(&replay);
        int warm_completions = replay.completed;
        int64_t warm_work = replay.metrics.work;
        int64_t preceding = 0, final = 0;
        while (replay.tick < split) {
            step(&replay);
            preceding += replay.metrics.inflight;
        }
        while (replay.tick < window) {
            step(&replay);
            final += replay.metrics.inflight;
        }
        int unfinished = replay.metrics.inflight;
        double throughput = (double)(replay.completed - warm_completions) / middle;
        double work_rate = (double)(replay.metrics.work - warm_work) / middle;
        int64_t used, available;
        pool_work(&replay, &used, &available);
        while (replay.completed < replay.nj && replay.tick < window - 1 + target &&
               !blocked(&replay)) step(&replay);
        const char *outcome = replay.completed == replay.nj ? "complete" :
            blocked(&replay) ? "blocked" : "deadline_horizon";
        Latency l = measure_latency(&replay, middle, window, target);
        double before = (double)preceding / (split - middle);
        double after = (double)final / (window - split);
        int pass = l.samples && l.p95 <= target && l.misses * 100 <= l.arrivals &&
            after <= before + 1.0;
        if (pass) highest = rate;
        printf("%s{\"arrival_rate\":%d,\"throughput\":%.6f,\"work_rate\":%.6f,"
               "\"outcome\":\"%s\",\"unfinished_after_followup\":%d,"
               "\"cohort\":%d,\"latency_samples\":%d,\"deadline_misses\":%d,"
               "\"preceding_inflight\":%.6f,\"final_inflight\":%.6f,"
               "\"window_unfinished\":%d,\"capacity_utilization\":",
            rate == 1 ? "" : ",", rate, throughput, work_rate, outcome,
            replay.nj - replay.completed, l.arrivals, l.samples,
            l.misses, before, after, unfinished);
        utilization(stdout, used, available, "null");
        if (l.samples) printf(",\"p50\":%d,\"p95\":%d,\"p99\":%d", l.p50, l.p95, l.p99);
        else printf(",\"p50\":null,\"p95\":null,\"p99\":null");
        printf(",\"passed\":%s}", pass ? "true" : "false");
    }
    printf("],\"highest_passing_rate\":");
    if (highest) printf("%d", highest);
    else printf("null");
    puts("}");
    return 2;
}

static int write_comparison(const Simulation *s, int window, FILE *out)
{
    fputs("policy,status,window_completed,window_unfinished,throughput,window_active_ticks,"
          "final_tick,completed,mean_response,mean_wait,mean_turnaround,utilization,"
          "low_response,medium_response,high_response,max_low_wait,"
          "arrival_rate,work_rate,mean_inflight,peak_inflight,end_inflight,mean_waiting,"
          "peak_waiting,end_waiting,capacity_utilization,latency_samples,p50,p95,p99,"
          "deadline_ticks,deadline_misses,deadline_miss_rate\n", out);
    for (int p = RR; p <= ADAPTIVE; ++p) {
        replay = *s;
        replay.policy = p;
        replay.trace = 0;
        reset(&replay);
        while (replay.tick < window) step(&replay);
        int active = 0, admitted = 0;
        for (int i = 1; i <= replay.ns; ++i) active += replay.servers[i].active;
        for (int i = 1; i <= replay.nj; ++i) admitted += replay.jobs[i].state != FUTURE;
        fprintf(out, "%s,", policies[p]);
        Metrics observed = replay.metrics;
        int completed = replay.completed;
        const char *status = run(&replay);
        int final_tick = 0;
        int64_t response[3] = {0}, wait = 0, turnaround = 0;
        int count[3] = {0}, max_low = 0, busy = 0, total_active = 0;
        for (int i = 1; i <= replay.nj; ++i) {
            const Request *r = &replay.jobs[i];
            if (r->state != DONE) continue;
            ++count[r->priority];
            response[r->priority] += r->first - r->arrival;
            wait += r->wait;
            turnaround += r->finish - r->arrival;
            if (!r->priority && r->wait > max_low) max_low = r->wait;
            if (r->finish > final_tick) final_tick = r->finish;
        }
        for (int i = 1; i <= replay.ns; ++i) {
            busy += replay.servers[i].busy;
            total_active += replay.servers[i].active;
        }
        fprintf(out, "%s,%d,%d,%.6f,%d,%d,%d,", status, completed, admitted - completed,
            (double)completed / window, active, final_tick, replay.completed);
        average(out, response[0] + response[1] + response[2], replay.completed);
        fputc(',', out);
        average(out, wait, replay.completed);
        fputc(',', out);
        average(out, turnaround, replay.completed);
        fputc(',', out);
        average(out, busy, total_active);
        for (int i = 0; i < 3; ++i) {
            fputc(',', out);
            average(out, response[i], count[i]);
        }
        fputc(',', out);
        if (count[0]) fprintf(out, "%d", max_low);
        fprintf(out, ",%.6f,%.6f,%.6f,%d,%d,%.6f,%d,%d,",
            (double)observed.arrivals / window, (double)observed.work / window,
            (double)observed.inflight_sum / window, observed.peak_inflight, observed.inflight,
            (double)observed.waiting_sum / window, observed.peak_waiting, observed.waiting);
        int64_t used, available;
        pool_work(&replay, &used, &available);
        utilization(out, used, available, "");
        Latency l = measure_latency(&replay, 0, window, 10);
        fprintf(out, ",%d,", l.samples);
        if (l.samples) fprintf(out, "%d,%d,%d", l.p50, l.p95, l.p99);
        else fputs(",,", out);
        fprintf(out, ",10,%d,", l.misses);
        if (!l.unresolved) utilization(out, l.misses, l.arrivals, "");
        fputc('\n', out);
    }
    return !ferror(out);
}

static int compare(const Simulation *s, int window, const char *path)
{
    FILE *out = path ? fopen(path, "w") : stdout;
    if (!out) return 0;
    int ok = write_comparison(s, window, out);
    return path ? fclose(out) == 0 && ok : ok;
}

/* The comparison writer emits fixed ASCII field names, enum tokens and numbers. */
static char *next_field(char **cursor)
{
    char *field = *cursor;
    if (!field) return NULL;
    char *end = strpbrk(field, ",\r\n");
    *cursor = end && *end == ',' ? end + 1 : NULL;
    if (end) *end = '\0';
    return field;
}

static int compare_json(const Simulation *s, int window)
{
    FILE *out = tmpfile();
    if (!out) return 0;
    int ok = write_comparison(s, window, out);
    rewind(out);
    char header[1024], rows[4][1024];
    if (ok) ok = fgets(header, sizeof header, out) != NULL;
    for (int i = 0; ok && i < 4; ++i) ok = fgets(rows[i], sizeof rows[i], out) != NULL;
    fclose(out);
    if (!ok) return 0;
    printf("{\"ok\":true,\"window\":%d,\"rows\":[", window);
    for (int i = 0; i < 4; ++i) {
        char keys[1024];
        strcpy(keys, header);
        char *key_cursor = keys, *value_cursor = rows[i], *key;
        printf("%s{", i ? "," : "");
        for (int column = 0; (key = next_field(&key_cursor)); ++column) {
            const char *value = next_field(&value_cursor);
            printf("%s\"%s\":", column ? "," : "", key);
            if (!value || !*value) fputs("null", stdout);
            else if (column < 2) printf("\"%s\"", value);
            else fputs(value, stdout);
        }
        putchar('}');
    }
    puts("]}");
    return 2;
}

static int execute(Simulation *s, const char *line)
{
    int a, b, c;
    char word[512], extra;
    if (sscanf(line, "benchmark %d %d %d %c", &a, &b, &c, &extra) == 3)
        return benchmark(s, a, b, c);
    if (strcmp(line, "status") == 0) {
        snapshot(s);
        return 2;
    }
    if (strcmp(line, "reset") == 0) {
        reset(s);
        return 1;
    }
    if (strcmp(line, "clear") == 0) {
        clear(s);
        return 1;
    }
    if (strcmp(line, "run") == 0) {
        const char *status = run(s);
        printf("{\"ok\":true,\"status\":\"%s\",\"tick\":%d}\n", status, s->tick);
        return 2;
    }
    if (sscanf(line, "policy %511s %c", word, &extra) == 1 && !s->tick) {
        for (int i = RR; i <= ADAPTIVE; ++i)
            if (strcmp(word, policies[i]) == 0) {
                s->policy = i;
                return 1;
            }
    }
    if (sscanf(line, "step %d %c", &a, &extra) == 1 && a > 0 && a <= MAX_TICK - s->tick) {
        capture_events = machine_mode && a == 1;
        event_count = 0;
        if (capture_events) fputs("{\"ok\":true,\"events\":[", stdout);
        for (int i = 0; i < a; ++i) step(s);
        if (capture_events) {
            capture_events = 0;
            puts("]}");
            return 2;
        }
        return 1;
    }
    if (sscanf(line, "trace %d %c", &a, &extra) == 1 && (a == 0 || a == 1)) {
        s->trace = a;
        return 1;
    }
    if (sscanf(line, "job %d %c", &a, &extra) == 1 && a > 0 && a <= s->nj) {
        const Request *r = &s->jobs[a];
        printf("{\"ok\":true,\"id\":%d,\"state\":%d,\"arrival\":%d,\"priority\":%d,"
               "\"effective\":%d,\"work\":%d,\"remaining\":%d,\"wait\":%d,"
               "\"first\":%d,\"finish\":%d,\"server\":%d}\n",
            a, r->state, r->arrival, r->priority, effective(r), r->work, r->left,
            r->wait, r->first, r->finish, r->server);
        return 2;
    }
    if (sscanf(line, "generate %d %d %c", &a, &b, &extra) == 2 &&
        a > 0 && a <= MAX_REQUESTS - s->nj && s->tick <= MAX_TICK - 10 &&
        a <= (int)(sizeof s->events / sizeof *s->events) - s->ne) {
        uint32_t seed = (uint32_t)b;
        for (int i = 0; i < a; ++i) {
            seed = seed * UINT32_C(1664525) + UINT32_C(1013904223);
            request(s, s->tick + (int)(seed % 10), 1 + (int)((seed >> 8) % 20),
                (int)((seed >> 16) % 3));
        }
        return 1;
    }
    if (sscanf(line, "save %511[^\n]", word) == 1) return save(s, word);
    if (sscanf(line, "load %511[^\n]", word) == 1) return load(s, word);
    if (sscanf(line, "export %d %511[^\n]", &a, word) == 2 && a > 0 && a <= MAX_TICK)
        return compare(s, a, word);
    if (sscanf(line, "compare %d %c", &a, &extra) == 1 && a > 0 && a <= MAX_TICK)
        return machine_mode ? compare_json(s, a) : compare(s, a, NULL) ? 2 : 0;
    return configure(s, line);
}

int main(int argc, char **argv)
{
    int machine = argc == 2 && strcmp(argv[1], "--stdio") == 0;
    machine_mode = machine;
    if (argc > 1 && !machine) {
        fputs("usage: loadsphere [--stdio]\n", stderr);
        return 1;
    }
    clear(&live);
    char line[512];
    if (!machine) puts("LoadSphere Relay. Enter help for commands.");
    while (1) {
        if (!machine) {
            fputs("loadsphere> ", stdout);
            fflush(stdout);
        }
        if (!fgets(line, sizeof line, stdin)) break;
        if (!strchr(line, '\n') && !feof(stdin)) {
            int ch;
            while ((ch = getchar()) != '\n' && ch != EOF) {}
            puts("{\"ok\":false,\"error\":\"line too long\"}");
            fflush(stdout);
            continue;
        }
        line[strcspn(line, "\r\n")] = '\0';
        if (strcmp(line, "quit") == 0) {
            if (machine) puts("{\"ok\":true}");
            break;
        }
        if (!machine && strcmp(line, "help") == 0) {
            puts("server SPEED STATE (0 active, 1 standby, 2 failed)\n"
                 "add TICK WORK PRIORITY (0 low, 1 medium, 2 high) | generate COUNT SEED\n"
                 "policy rr|least|weighted|adaptive | scale ENABLE BACKLOG UP DOWN\n"
                 "fail TICK SERVER | recover TICK SERVER | trace 0|1\n"
                 "step N | run | status | job ID | reset | clear\n"
                 "save PATH | load PATH | compare WINDOW | export WINDOW PATH | quit\n"
                 "benchmark MAX_RATE WINDOW TARGET");
            continue;
        }
        int result = 0;
        if (!machine || strncmp(line, "trace", 5) != 0)
            result = execute(&live, line);
        if (result == 1) puts("{\"ok\":true}");
        if (!result) puts("{\"ok\":false,\"error\":\"invalid command or operation failed\"}");
        fflush(stdout);
    }
    return 0;
}
