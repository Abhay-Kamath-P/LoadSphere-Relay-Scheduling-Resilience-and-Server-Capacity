import concurrent.futures, json, subprocess, time, urllib.request, urllib.error
from collections import Counter
from pathlib import Path
root = Path(__file__).resolve().parent.parent
procs = []
def start(name, *args):
    proc = subprocess.Popen([str(root/'build'/name), *args], cwd=root, creationflags=subprocess.CREATE_NO_WINDOW)
    procs.append(proc)
    return proc
def call(path, body=None):
    req=urllib.request.Request('http://127.0.0.1:8080'+path, data=json.dumps(body,separators=(',',':')).encode() if body else None, method='PUT' if body else 'GET')
    with urllib.request.urlopen(req, timeout=6) as resp:
        return json.load(resp) if 'json' in resp.headers['Content-Type'] else resp.read()
def wait_health(count):
    for _ in range(100):
        try:
            if sum(n['healthy'] for n in call('/api/status')['servers'])==count: return
        except OSError: pass
        time.sleep(.15)
    raise AssertionError('Health monitor did not converge')
try:
    nodes=[start('loadsphere-v2-demo.exe',key,delay) for key,delay in zip('ABC',['50','400','75'])]
    core=start('loadsphere-v2-balancer.exe')
    wait_health(3)
    assert all(p.poll() is None for p in procs)
    assert b'LoadSphere' in call('/')
    # Two three-unit jobs on a single server with two units per tick.
    config=[0,2,1,0,3,1,42,0,2,1,2,2,2,2,2,2,2,2]
    run=call('/api/simulate',config)
    assert run['results']==[[0,2,2,1],[2,4,2,1]]
    assert run['metrics']['wait']==1 and run['metrics']['p95']==4
    assert run['distribution']==[[0,2],[2,4]] and run['utilization']==[100]
    assert call('/api/simulate',config+[1,0,1])['metrics']['done']==0
    assert call('/api/simulate',config+[1,0,1,4,0,0])['metrics']['elapsed']==7
    for mode in range(4):
        workload=[mode,100,8,2,0,3,4,2,3,1,1,2,3,4,5,6,7,8,5,0,1,11,0,0]
        experiment=call('/api/simulate',workload)
        assert experiment['metrics']['done']==100
        assert experiment==call('/api/simulate',workload)
        if mode==0: jobs=experiment['jobs']
        assert experiment['jobs']==jobs
    assert [r['rate'] for r in call('/api/benchmark',[8,2,12]) if r['pass']]==[1,2,3,4]
    print('PASS: seeded experiments, metrics, outage replay and capacity sweep')
    assert [call('/proxy/work')['server'] for _ in range(6)]==list('ABCABC')
    call('/api/algorithm',{'algorithm':'least_connections'})
    with concurrent.futures.ThreadPoolExecutor(6) as pool:
        counts=Counter(pool.map(lambda _:call('/proxy/work')['server'],range(48)))
    assert counts['B'] < counts['A'] and counts['B'] < counts['C'], counts
    print('Least Connections distribution:',counts)
    assert len(call('/api/requests?limit=25'))==25
    for p in nodes: p.terminate()
    wait_health(0)
    try: call('/proxy/work')
    except urllib.error.HTTPError as e: assert e.code==503
    else: raise AssertionError('Expected 503')
    start('loadsphere-v2-demo.exe','B','50')
    wait_health(1)
    assert call('/proxy/work')['server']=='B'
    assert call('/api/status')['total']==56
    print('PASS: round robin, concurrent least connections, logs, metrics, outage and recovery')
finally:
    for proc in reversed(procs):
        if proc.poll() is None: proc.terminate()
        proc.wait()

