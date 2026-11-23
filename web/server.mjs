import {createServer} from 'node:http';
import {spawn} from 'node:child_process';
import {readFile} from 'node:fs/promises';
import {createInterface} from 'node:readline';
import {fileURLToPath} from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const port = Number(process.env.LOADSPHERE_PORT || 4173);
const host = '127.0.0.1';
const engine = spawn(process.platform === 'win32' ? './loadsphere.exe' : './loadsphere',
  ['--stdio'], {cwd: root, windowsHide: true});
let pending;
let engineError;
let queue = Promise.resolve();
function engineFailed(error) {
  engineError = error;
  pending?.reject(error);
  pending = undefined;
}
engine.on('error', engineFailed);
engine.on('exit', () => engineFailed(new Error('C engine exited. Restart the web server.')));
engine.stdin.on('error', engineFailed);
engine.stderr.pipe(process.stderr);
createInterface({input: engine.stdout}).on('line', line => {
  const request = pending;
  pending = undefined;
  if (!request) return;
  try { request.resolve(JSON.parse(line)); }
  catch (error) { request.reject(error); }
});

function send(command) {
  const task = queue.then(() => new Promise((resolve, reject) => {
    if (engineError) return reject(engineError);
    pending = {resolve, reject};
    engine.stdin.write(command + '\n');
  }));
  queue = task.catch(() => {});
  return task;
}

const commandPattern = /^(?:status|reset|step 1|job \d{1,5}|policy (?:rr|least|weighted|adaptive)|scale [01] 4 2 5|load scenarios\/(?:registration|steady|mixed|capacity|timing|recovery)\.ls|(?:fail|recover) \d{1,7} \d{1,2}|add \d{1,7} \d{1,7} [012]|compare \d{1,4}|benchmark \d{1,4} \d{1,4} \d{1,4})$/;
const files = new Map([
  ['/', ['index.html', 'text/html']], ['/style.css', ['style.css', 'text/css']],
  ['/app.js', ['app.js', 'text/javascript']],
]);

function json(response, code, data) {
  response.writeHead(code, {'Content-Type': 'application/json', 'Cache-Control': 'no-store'});
  response.end(JSON.stringify(data));
}

const server = createServer(async (request, response) => {
  try {
    if (request.headers.host !== `${host}:${port}`) return json(response, 403, {error: 'Open the loopback URL printed by the server.'});
    if (request.method === 'POST' && request.url === '/api/command') {
      if (request.headers.origin && request.headers.origin !== `http://${host}:${port}`)
        return json(response, 403, {error: 'Unexpected request origin.'});
      let body = '';
      for await (const chunk of request) {
        body += chunk;
        if (body.length > 512) return json(response, 413, {error: 'Command too long.'});
      }
      let command;
      try { ({command} = JSON.parse(body)); }
      catch { return json(response, 400, {error: 'Invalid command body.'}); }
      if (typeof command !== 'string' || /[\r\n]/.test(command) || !commandPattern.test(command))
        return json(response, 400, {error: 'Unsupported command.'});
      const result = await send(command);
      return json(response, result.ok ? 200 : 422, result);
    }
    const file = files.get(request.url);
    if (request.method !== 'GET' || !file) return json(response, 404, {error: 'Not found.'});
    const content = await readFile(new URL(file[0], import.meta.url));
    response.writeHead(200, {'Content-Type': file[1] + '; charset=utf-8', 'Cache-Control': 'no-store'});
    response.end(content);
  } catch (error) {
    json(response, 500, {error: error.message});
  }
});

server.on('error', error => { console.error(error.message); engine.kill(); process.exitCode = 1; });
server.listen(port, host, () => console.log(`LoadSphere Relay · http://${host}:${port}`));
process.on('exit', () => engine.kill());
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => process.exit(0));
