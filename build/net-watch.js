'use strict';
// Довгий мережевий вимір ВСТАНОВЛЕНОЇ копії (Б+ 2 у docs/PLAN.md), Windows.
//   npm run net-watch -- watch  [--exe "<шлях до W3IR Browser.exe>"] [--interval 3] [--log <файл>]
//   npm run net-watch -- report [--log <файл>]
// watch: раз на --interval с опитує TCP-з'єднання всіх процесів із цим exe і дописує в журнал (JSON Lines) кожну нову адресу
//   разом з ім'ям з кешу DNS Windows на мить першої появи. Перезапуск продовжує наявний журнал. Зупинка — Ctrl+C.
// report: групує журнал за іменами й зіставляє з таблицею «Мережеві запити браузера» (docs/ARCHITECTURE.md).
// Журнал лежить поза репозиторієм (за замовчуванням %USERPROFILE%\w3ir-netwatch\netwatch.jsonl) і містить імена хостів,
// які відкривали сторінки, тому не публікується. UDP/QUIC не охоплено. Нічого в браузері й профілі не змінюється.
const path = require('path');
const fs = require('fs');
const os = require('os');
const { spawnSync } = require('child_process');

const args = process.argv.slice(2);
const mode = args[0];
const opt = (n, d) => { const i = args.indexOf('--' + n); return i > 0 && args[i + 1] ? args[i + 1] : d; };
const exe = opt('exe', [path.join(process.env.ProgramFiles || 'C:/Program Files', 'W3IR Browser', 'W3IR Browser.exe'), path.join(process.env.LOCALAPPDATA || '', 'Programs', 'W3IR Browser', 'W3IR Browser.exe')].find(p => fs.existsSync(p)) || '');
const interval = Math.max(1, Number(opt('interval', 3)));
const logFile = opt('log', path.join(os.homedir(), 'w3ir-netwatch', 'netwatch.jsonl'));
const sleep = (ms) => new Promise(r => setTimeout(r, ms));

// Власні запити застосунку з таблиці в docs/ARCHITECTURE.md. Усе поза списком у звіті — «потребує перевірки»:
// або сторінка, яку відкрив користувач, або несподіваний запит.
const KNOWN = [
  ['githubusercontent.com', 'правила реклами, списки загроз'],
  ['gitlab.io', 'списки загроз'],
  ['github.com', 'оновлення, GitHub'],
  ['coingecko.com', 'ціни токенів (гаманець)'],
  ['pwnedpasswords.com', 'перевірка пароля'],
  ['ipfs.io', 'шлюз IPFS'], ['dweb.link', 'шлюз IPFS'], ['w3s.link', 'шлюз IPFS'],
  ['arweave.net', 'шлюз Arweave'], ['irys.xyz', 'шлюз Arweave'], ['arweave.dev', 'шлюз Arweave'],
  ['publicnode.com', 'RPC гаманця'], ['drpc.org', 'RPC гаманця'], ['1rpc.io', 'RPC гаманця'],
];
const known = (host) => { const k = KNOWN.find(([d]) => host === d || host.endsWith('.' + d)); return k ? k[1] : null; };

function ps(script, env) {
  const r = spawnSync('powershell', ['-NoProfile', '-Command', script], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, env: { ...process.env, ...env } });
  return String(r.stdout || '').trim();
}
const parse = (out) => { try { return [].concat(JSON.parse(out || '[]')).filter(Boolean); } catch { return []; } };

function snapshot() {
  return parse(ps(`$pids = @(Get-CimInstance Win32_Process | Where-Object { $_.ExecutablePath -eq $env:W3IR_EXE } | ForEach-Object { $_.ProcessId })
if ($pids.Count -eq 0) { '[]'; exit }
@(Get-NetTCPConnection -ErrorAction SilentlyContinue | Where-Object { $pids -contains $_.OwningProcess -and $_.RemoteAddress -notin @('127.0.0.1','::1','0.0.0.0','::') -and $_.State -ne 'Listen' } | Select-Object RemoteAddress,RemotePort) | ConvertTo-Json -Compress`, { W3IR_EXE: exe }));
}
function dnsNames() {
  const m = new Map();
  for (const e of parse(ps('@(Get-DnsClientCache -ErrorAction SilentlyContinue | Where-Object { $_.Data } | Select-Object Entry,Data) | ConvertTo-Json -Compress'))) m.set(String(e.Data), String(e.Entry));
  return m;
}
function readLog() {
  if (!fs.existsSync(logFile)) return [];
  return fs.readFileSync(logFile, 'utf8').split('\n').filter(Boolean).map(l => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
}

async function watch() {
  if (!fs.existsSync(exe)) { console.error('Немає встановленої копії: ' + exe + ' (задайте --exe)'); process.exit(1); }
  fs.mkdirSync(path.dirname(logFile), { recursive: true });
  const seen = new Set(readLog().map(r => r.addr));
  const names = new Map();
  let polls = 0, running = false, added = 0;
  console.log(`Стежу за: ${exe}\nЖурнал: ${logFile}\nКрок: ${interval} с. Зупинка — Ctrl+C. Уже в журналі адрес: ${seen.size}`);
  process.on('SIGINT', () => { console.log(`\nОпитувань: ${polls}, нових адрес у цьому запуску: ${added}.`); process.exit(0); });
  for (;;) {
    const conns = snapshot();
    polls++;
    const fresh = [...new Set(conns.map(c => `${c.RemoteAddress}:${c.RemotePort}`))].filter(a => !seen.has(a));
    if (conns.length && !running) { running = true; console.log('Процеси браузера знайдено.'); }
    if (!conns.length && running && polls % 20 === 0) running = false;
    if (fresh.length) {
      for (const [ip, n] of dnsNames()) names.set(ip, n);
      const lines = fresh.map(addr => {
        seen.add(addr);
        added++;
        const rec = { t: new Date().toISOString(), addr, name: names.get(addr.replace(/:\d+$/, '')) || null };
        console.log(`+ ${rec.addr.padEnd(26)} ${rec.name || "(ім'я невідоме)"}`);
        return JSON.stringify(rec);
      });
      fs.appendFileSync(logFile, lines.join('\n') + '\n');
    }
    await sleep(interval * 1000);
  }
}

function report() {
  const recs = readLog();
  if (!recs.length) { console.log('Журнал порожній або відсутній: ' + logFile); return; }
  const groups = new Map();
  for (const r of recs) {
    const key = (r.name || "(ім'я невідоме)").toLowerCase();
    const g = groups.get(key) || { n: 0, first: r.t, last: r.t, ports: new Set() };
    g.n++; g.last = r.t; g.first = g.first < r.t ? g.first : r.t;
    g.ports.add(r.addr.split(':').pop());
    groups.set(key, g);
  }
  console.log(`Журнал: ${logFile}\nЗаписів: ${recs.length}, від ${recs[0].t} до ${recs[recs.length - 1].t}\n`);
  const rows = [...groups].sort((a, b) => b[1].n - a[1].n);
  const ok = rows.filter(([h]) => known(h)), rest = rows.filter(([h]) => !known(h));
  const print = (title, list, why) => {
    console.log(`--- ${title} (${list.length})`);
    for (const [h, g] of list) console.log(`  ${h.padEnd(44)} ${String(g.n).padStart(4)}×  порти ${[...g.ports].join(',')}  ${g.first.slice(0, 16)} … ${g.last.slice(0, 16)}${why ? '  ' + why(h) : ''}`);
    if (!list.length) console.log('  (немає)');
  };
  print('Очікувані (таблиця ARCHITECTURE.md)', ok, known);
  print('Потребує перевірки: сторінка, яку відкривали, або несподіваний запит', rest);
  console.log('\nЗвірте другий список із тим, що відкривали у вікні браузера. Адреса без імені (кеш DNS уже забув запис) теж потребує розбору.');
}

if (process.platform !== 'win32') { console.error('Лише для Windows.'); process.exit(1); }
if (mode === 'watch') watch().catch(e => { console.error('ПОМИЛКА:', e.message); process.exit(1); });
else if (mode === 'report') report();
else { console.error('Використання: npm run net-watch -- watch|report [--exe <шлях>] [--interval 3] [--log <файл>]'); process.exit(1); }
