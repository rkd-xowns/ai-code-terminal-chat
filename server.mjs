// 터미널 claude(-p 모드)를 브라우저 채팅으로 쓰는 작은 서버. 내 맥(127.0.0.1)에서만 열린다.
import http from 'node:http';
import { spawn, execFileSync } from 'node:child_process';
import { readFileSync, readdirSync, statSync, existsSync, writeFileSync, unlinkSync, mkdirSync, appendFileSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const PORT = Number(process.env.PORT || 4321);
// 작업 폴더(이 안의 폴더들이 대화 폴더 목록이 됨). 맥 앱이 CHAT_ROOT로 넘겨 준다.
const DEV = process.env.CHAT_ROOT || path.join(homedir(), 'dev');
const HERE = path.dirname(fileURLToPath(import.meta.url)); // 앱 이름에 빈칸이 있어도 맞는 경로
// 백업 등 쓰는 파일은 앱 밖에 둔다(앱 안에 쓰면 서명이 깨짐)
const DATA = path.join(homedir(), 'Library/Application Support/claude-chat');
// 공개판은 `build.sh release`가 앱 안에 'public' 파일을 넣음. 공개판에서는 로컬 정리 시험(둘 다 돌려 비교·wrap-log 기록)만 끔. 나머지 기능은 같음.
const PUBLIC = existsSync(path.join(HERE, 'public'));

// 데스크톱 앱이 업데이트되면 버전 폴더가 바뀌므로 매번 가장 최근 것을 찾는다.
function findClaude() {
  if (process.env.CLAUDE_BIN) return process.env.CLAUDE_BIN;
  // 1) 터미널에 설치한 claude (PATH, 기본 설치 위치)
  // 2) Claude 데스크톱 앱에 들어 있는 claude. 여러 개면 가장 최근에 바뀐 것을 쓴다.
  const found = [];
  for (const dir of new Set([...(process.env.PATH || '').split(':'), path.join(homedir(), '.local/bin'), path.join(homedir(), '.claude/local')])) {
    const bin = dir && path.join(dir, 'claude');
    if (bin && existsSync(bin)) found.push({ bin, t: statSync(bin).mtimeMs });
  }
  const base = path.join(homedir(), 'Library/Application Support/Claude/claude-code');
  for (const ver of existsSync(base) ? readdirSync(base) : []) {
    for (const hash of readdirSync(path.join(base, ver), { withFileTypes: true })) {
      const bin = path.join(base, ver, hash.name, 'claude.app/Contents/MacOS/claude');
      if (hash.isDirectory() && existsSync(bin)) found.push({ bin, t: statSync(bin).mtimeMs });
    }
  }
  if (!found.length) throw new Error('claude 실행 파일을 못 찾았어요. Claude Code를 설치하고 터미널에서 claude로 한 번 로그인해 주세요.');
  return found.sort((a, b) => b.t - a.t)[0].bin;
}

function folders() {
  return ['.', ...readdirSync(DEV, { withFileTypes: true })
    .filter(d => d.isDirectory() && !d.name.startsWith('.'))
    .map(d => d.name)].sort();
}

// 다른 웹사이트가 이 서버에 몰래 요청을 보내 claude를 실행하지 못하게 막는다.
function sameOrigin(req) {
  const ok = [`http://localhost:${PORT}`, `http://127.0.0.1:${PORT}`];
  return ok.includes('http://' + req.headers.host) && (!req.headers.origin || ok.includes(req.headers.origin));
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let s = '';
    req.on('data', c => { s += c; if (s.length > 1e6) reject(new Error('too big')); });
    req.on('end', () => { try { resolve(JSON.parse(s)); } catch (e) { reject(e); } });
  });
}

const MODES = ['auto', 'default', 'acceptEdits', 'plan'];
const PONYTAIL = ['off', 'lite', 'full', 'ultra'];
const MODELS = ['claude-opus-5-5', 'claude-sonnet-5-5', 'claude-haiku-5-5'];
const SESSION_RE = /^[0-9a-f-]{36}$/;
const RULE_RE = /^[A-Za-z_][\w-]*(\([^\n]{1,500}\))?$/;
const pending = new Map(); // 허락 질문 id → { child, input }
// 출력 토큰을 줄이려고 짧은 음슴체로 답하게 한다
const STYLE = '한국어 답은 음슴체로 짧게 씀(예: "테스트하는 중임", "실행하지 않음", "고침"). 인사·맞장구·되풀이 요약은 빼고 필요한 내용만. 코드와 파일 내용은 이 말투 규칙과 상관없이 원래대로 씀.';

// claude를 한 번 돌려 결과 JSON 하나를 받는다
function runClaude(args, cwd) {
  return new Promise((resolve, reject) => {
    const child = spawn(findClaude(), [...args, '--output-format', 'json'], { cwd });
    let out = '', err = '';
    child.stdout.on('data', d => { out += d; });
    child.stderr.on('data', d => { err += d; });
    child.on('error', reject);
    child.on('close', () => { try { resolve(JSON.parse(out)); } catch { reject(new Error(err || out || 'claude 응답을 읽지 못했어요')); } });
  });
}

// 'Nov 29 at 10:19pm (Asia/Seoul)' 또는 '10:19pm (...)' → 밀리초. 맥 시간대가 글의 시간대와 같다고 봄.
// shortcut: 다른 시간대로 설정된 맥이면 어긋남, 그때 Intl로 시간대 계산 추가
function resetAt(text, now = new Date()) {
  const m = text.match(/(?:([A-Z][a-z]{2}) (\d+) at )?(\d+)(?::(\d+))?\s*(am|pm)/i);
  if (!m) return null;
  const d = new Date(now);
  d.setHours((Number(m[3]) % 12) + (m[5].toLowerCase() === 'pm' ? 12 : 0), Number(m[4] || 0), 0, 0);
  if (m[1]) {
    d.setMonth('JanFebMarAprMayJunJulAugSepOctNovDec'.indexOf(m[1]) / 3, Number(m[2]));
    if (d < now - 864e5) d.setFullYear(d.getFullYear() + 1);
  } else if (d < now) d.setDate(d.getDate() + 1);
  return d.getTime();
}

// '/usage'는 토큰을 쓰지 않는다. 결과 글에서 두 줄만 뽑는다.
async function usage() {
  const r = await runClaude(['-p', '/usage'], DEV);
  const pick = re => { const m = r.result?.match(re); return m ? { pct: Number(m[1]), resets: m[2].trim(), at: resetAt(m[2]) } : null; };
  return { session: pick(/Current session: (\d+)% used · resets (.+)/), week: pick(/Current week \(all models\): (\d+)% used · resets (.+)/) };
}

// 가벼운 대화: 코딩 안내·도구·설정 파일·플러그인을 빼고 웹 검색만 남긴다 (기본 입력 약 3만 6천 → 1,800 토큰, 2026-11-28 측정).
// 대화 이어가기는 실행 폴더별로 저장되므로 항상 같은 빈 폴더에서 돌린다.
// 폴더 대화에서 쓰는 도구만 남긴다. 아티팩트·예약·워크트리 등을 빼면 한 턴 입력 약 3만 8천 → 2만 5천 (2026-11-28 측정).
// ToolSearch는 외부 연결(MCP) 도구를 불러올 때 필요하고, Skill은 플러그인 스킬에 필요하다.
// Task(다른 작업자 부르기)는 '에이전트' 스위치를 켤 때만 넣는다.
const CODE_TOOLS = 'Bash,Read,Edit,Write,Skill,WebSearch,ToolSearch';

const LIGHT_DIR = path.join(DATA, 'light');
const lightArgs = () => [
  '--system-prompt', `너는 친절한 대화 도우미임. 오늘 날짜는 ${new Date().toLocaleDateString('sv-SE')}. ${STYLE} 최신 정보가 필요하면 웹 검색을 씀.`,
  '--tools', 'WebSearch', '--allowedTools', 'WebSearch',
  '--strict-mcp-config', '--disable-slash-commands', '--setting-sources', '',
];

// ---- / 명령 목록과 ponytail 켜짐 여부 ----
// '/usage'는 토큰을 안 쓰는데, 시작 신호(init)에 그 폴더에서 쓸 수 있는 / 명령과 켜진 플러그인이 들어 있다.
// 터미널 모드(-p)에서는 의미 없는 화면용 명령은 뺀다.
const HIDE_CMDS = new Set(['clear', 'color', 'config', 'output-style', 'effort', 'fast', 'focus', 'heapdump', 'model',
  'rename', 'mcp', 'import', 'agents', 'auto-mode-setup', 'autocompact', 'design-consent', 'design-revoke',
  'team-onboarding', 'list-agents', 'workflow-launch-exec', 'reload-plugins', 'reload-skills', 'doctor',
  'usage-credits', 'extra-usage', 'ultrareview', 'advisor', 'insights', 'recap', 'goal', 'skill-doctor',
  'ship-local', 'steward', 'login', 'logout']);
// / 명령 설명(말풍선용). 기본 명령은 설명 파일이 없어 한국어로 직접 적음. 새 기본 명령이 생기면 여기에 더함.
const CMD_KO = {
  'compact': '지금까지의 대화를 요약해서 줄임. 토큰을 아낄 때 씀',
  'claude-approvals': 'GitHub에서 Claude가 PR을 승인하는 규칙 파일(.claude/approvals.yml) 만들기·고치기·설명',
  'context': '지금 대화가 입력 토큰을 어디에 얼마나 쓰는지 보여 줌',
  'init': '이 폴더를 읽고 CLAUDE.md(프로젝트 안내 파일)를 새로 만듦',
  'usage': '사용 한도(5시간·이번 주)를 보여 줌. 토큰 안 씀',
  'security-review': '지금 브랜치에서 바뀐 코드의 보안 검토',
  'code-review': '바뀐 코드에서 버그를 찾는 검토. 앞에 low~max로 꼼꼼함을 정함(max·ultra는 비쌈)',
  'simplify': '바뀐 코드를 더 단순하게 다듬고 바로 고침(버그 찾기는 안 함)',
  'verify': '바꾼 것이 실제로 잘 도는지 확인함',
  'debug': '이 세션의 디버그 기록을 켜고 문제 원인을 같이 찾음',
  'batch': '큰 변경을 계획한 뒤 작업자 5~30명이 나눠 맡아 각자 PR을 올림(비쌈)',
  'loop': '명령을 정해진 간격으로 계속 반복 실행함(예: /loop 5m /명령)',
  'schedule': '클라우드에서 정해진 시간에 도는 예약 작업을 만들고 관리함',
  'claude-api': 'Claude API·SDK 참고서(모델 이름, 가격, 캐시, 도구 사용 등)',
  'run': '이 프로젝트 앱을 실행해서 바꾼 것이 화면에서 잘 되는지 봄',
  'run-skill-generator': '이 프로젝트에 맞는 앱 실행 방법(run 스킬)을 만들어 둠',
  'plugin-authoring': 'Claude 화면·동작을 바꾸는 모드(테마, 패널, 훅, / 명령) 만들기',
  'update-config': 'Claude Code 설정(settings.json)을 바꿈: 허락 규칙, 훅, 환경 변수',
  'fewer-permission-prompts': '자주 쓰는 읽기 명령을 허락 목록에 넣어 허락 묻는 횟수를 줄임',
  'dataviz': '차트·그래프·대시보드를 보기 좋게 만드는 안내',
  'design': '짧은 설명으로 새 디자인 결과물을 만듦',
  'design-sync': '디자인 결과물과 코드를 맞춤',
  'ponytail:ponytail': '최소한의 코드로 문제를 푸는 모드. lite·full·ultra 단계',
  'ponytail:ponytail-audit': '저장소 전체 점검: 버그, 보안 구멍, 지울 코드. 보고만 하고 안 고침',
  'ponytail:ponytail-debt': '코드에 남긴 shortcut(임시 처리) 주석을 모아 빚 목록으로 보여 줌',
  'ponytail:ponytail-gain': 'ponytail이 아낀 코드·비용·시간 측정값을 보여 줌',
  'ponytail:ponytail-help': 'ponytail 단계와 명령 빠른 안내',
  'ponytail:ponytail-review': '바뀐 코드 검토: 맞는지, 안전한지, 필요 없는 줄은 없는지',
  'frontend-design:frontend-design': '새 화면을 만들 때 뻔하지 않은 디자인 방향을 잡아 줌',
  'anthropic-skills:built-in-browser': '데스크톱 앱 안의 브라우저 창을 쓰는 방법',
  'anthropic-skills:chrome-browser': '크롬 확장으로 내 크롬(로그인 상태 그대로)을 조종하는 방법',
  'anthropic-skills:computer-use': '내 맥 화면을 보고 클릭·입력으로 앱을 조작함',
  'anthropic-skills:deep-research': '여러 자료를 찾아 비교하고 긴 보고서로 정리함',
  'anthropic-skills:docs': '공유·댓글용 문서 만들기(보고서, 제안서, 이력서 등)',
  'anthropic-skills:docx': '워드(.docx) 파일 만들기·고치기',
  'anthropic-skills:google-workspace': '구글 문서·시트·슬라이드 만들기·고치기',
  'anthropic-skills:import-memory': '다른 AI의 기억 내보내기를 Claude 기억으로 가져옴',
  'anthropic-skills:morning': '아침 브리핑을 만들거나 평일마다 돌게 예약함',
  'anthropic-skills:pdf': 'PDF 읽기·합치기·나누기·만들기·글자 인식',
  'anthropic-skills:pptx': '파워포인트(.pptx) 발표 자료 만들기·고치기',
  'anthropic-skills:skill-creator': '새 스킬을 만들고 고치고 성능을 잼',
  'anthropic-skills:xlsx': '엑셀·CSV 파일 만들기·고치기',
};
// 파일이 있는 스킬·명령(내 스킬, 프로젝트 스킬, 플러그인)은 머리말의 description을 읽음
function descFromFile(f) {
  try {
    const m = /^---\n([\s\S]*?)\n---/.exec(readFileSync(f, 'utf8'));
    const d = m && /^description:[ \t]*(?:[>|]-?[ \t]*\n)?([\s\S]*?)(?=\n\S|$)/m.exec(m[1]);
    return d ? d[1].replace(/\s+/g, ' ').replace(/^["']|["']$/g, '').trim() : '';
  } catch { return ''; }
}
function skillDescs(folder) {
  const out = {}, ls = d => { try { return readdirSync(d); } catch { return []; } };
  const scan = (dir, prefix) => {
    for (const n of ls(path.join(dir, 'skills'))) { const d = descFromFile(path.join(dir, 'skills', n, 'SKILL.md')); if (d) out[prefix + n] = d; }
    for (const n of ls(path.join(dir, 'commands'))) if (n.endsWith('.md')) { const d = descFromFile(path.join(dir, 'commands', n)); if (d) out[prefix + n.slice(0, -3)] = d; }
  };
  const P = path.join(homedir(), '.claude/plugins/cache');
  for (const mk of ls(P)) for (const pl of ls(path.join(P, mk))) for (const v of ls(path.join(P, mk, pl))) scan(path.join(P, mk, pl, v), pl + ':');
  scan(path.join(homedir(), '.claude'), '');
  scan(path.join(DEV, folder, '.claude'), '');
  const all = { ...out, ...CMD_KO }; // 한국어로 직접 적은 것이 우선
  for (const k in all) if (!isKo(all[k])) { if (KO[all[k]]) all[k] = KO[all[k]]; else translate(all[k]); }
  return all;
}
// 영어 설명은 로컬 모델(Ollama)로 한 번 번역해 저장해 둠. 번역 전에는 영어 그대로 보임(Claude 토큰 0).
const KO_FILE = path.join(DATA, 'desc-ko.json');
// 영어 설명에 한글 몇 글자만 섞인 경우가 있어 비율로 봄(한글 한 글자가 영어 서너 글자 몫)
const isKo = t => (t.match(/[가-힣]/g) || []).length * 3 >= (t.match(/[A-Za-z]/g) || []).length;
const KO = (() => { try { return JSON.parse(readFileSync(KO_FILE, 'utf8')); } catch { return {}; } })();
const koQueue = new Set();
let koBusy = false;
function translate(en) {
  koQueue.add(en);
  if (koBusy) return;
  koBusy = true;
  (async () => {
    for (const t of koQueue) {
      koQueue.delete(t);
      try {
        const r = await fetch('http://127.0.0.1:11434/api/chat', { method: 'POST', signal: AbortSignal.timeout(60000),
          body: JSON.stringify({ model: LOCAL_MODEL, stream: false, think: false, options: { temperature: 0 },
            messages: [{ role: 'user', content: `아래 개발 도구 설명을 쉬운 한국어 한두 문장으로 옮겨. 끝은 "~함" 꼴 음슴체. 명령·파일 이름은 그대로 둬. 옮긴 글만 출력해.\n\n${t}` }] }) });
        const ko = ((await r.json()).message?.content || '').trim();
        if (isKo(ko)) { KO[t] = ko; writeFileSync(KO_FILE, JSON.stringify(KO, null, 1)); }
      } catch { break; } // Ollama가 꺼져 있으면 다음 기회에
    }
    koBusy = false;
  })();
}
const cmdCache = new Map(); // 폴더 → { t, p }
function folderInfo(folder) {
  const hit = cmdCache.get(folder);
  if (hit && Date.now() - hit.t < 10 * 60e3) return hit.p;
  const p = new Promise(resolve => {
    const fail = () => resolve({ commands: [], ponytail: null }); // 모르면 칸을 막지 않는다
    let child;
    try { child = spawn(findClaude(), ['-p', '--output-format', 'stream-json', '--verbose', '--strict-mcp-config', '/usage'], { cwd: path.join(DEV, folder) }); }
    catch { fail(); return; }
    let buf = '';
    child.stdout.on('data', d => {
      buf += d;
      let i;
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i); buf = buf.slice(i + 1);
        let e; try { e = JSON.parse(line); } catch { continue; }
        if (e.subtype !== 'init') continue;
        resolve({ commands: (e.slash_commands || []).filter(c => !HIDE_CMDS.has(c) && !c.startsWith('_'))
                  .sort((a, b) => a.includes(':') - b.includes(':') || a.localeCompare(b)), // 기본·프로젝트 명령 먼저, 플러그인 명령은 뒤
                  ponytail: (e.plugins || []).some(x => x.name === 'ponytail') });
        child.kill();
      }
    });
    child.on('error', fail);
    child.on('close', fail);
  });
  cmdCache.set(folder, { t: Date.now(), p });
  return p;
}

// ---- 토큰 사용량 (Claude가 남긴 대화 기록 파일을 읽기만 함. 토큰 안 씀) ----
const LOGS = path.join(homedir(), '.claude/projects');
const TOK_DAYS = 7;
let tokCache = { at: 0, data: null };
function tokens() {
  if (Date.now() - tokCache.at < 30000) return tokCache.data;
  const since = Date.now() - TOK_DAYS * 864e5, day = t => new Date(t).toLocaleDateString('sv');
  const days = {}, folders = {}, sessions = [], today = day(Date.now()), hours = Array.from({ length: 24 }, () => ({ input: 0, cache: 0, output: 0 })), msgs = [];
  for (let i = TOK_DAYS - 1; i >= 0; i--) days[day(Date.now() - i * 864e5)] = { input: 0, cache: 0, output: 0 };
  let dirs = []; try { dirs = readdirSync(LOGS); } catch {}
  for (const dir of dirs) for (const f of (() => { try { return readdirSync(path.join(LOGS, dir)); } catch { return []; } })()) {
    if (!f.endsWith('.jsonl')) continue;
    const file = path.join(LOGS, dir, f);
    try { if (statSync(file).mtimeMs < since) continue; } catch { continue; }
    const turns = new Map(); let cwd = '', msg = null;
    for (const line of readFileSync(file, 'utf8').split('\n')) {
      const isUser = line.includes('"type":"user"');
      if (!isUser && !line.includes('"usage"')) continue;
      let d; try { d = JSON.parse(line); } catch { continue; }
      const u = d.message?.usage, t = Date.parse(d.timestamp);
      if (isUser && d.type === 'user' && !d.isMeta && !d.isSidechain) { // 사용자가 친 말이면 새 메시지 시작(도구 결과는 건너뜀)
        const c = d.message?.content, txt = (typeof c === 'string' ? c : (c || []).filter(b => b.type === 'text').map(b => b.text).join(' ')).trim();
        if (txt && !txt.startsWith('<') && day(t) === today) msgs.push(msg = { t, text: txt.slice(0, 300), input: 0, cache: 0, output: 0, calls: 0, dir });
        else if (txt && !txt.startsWith('<')) msg = null;
        continue;
      }
      if (d.type !== 'assistant' || !u || !(t >= since)) continue;
      cwd = d.cwd || cwd;
      turns.set(d.message.id || d.uuid, { t, m: msg, i: u.input_tokens || 0, w: u.cache_creation_input_tokens || 0, r: u.cache_read_input_tokens || 0, o: u.output_tokens || 0 }); // 같은 답이 여러 줄이면 마지막 값
    }
    if (!turns.size) continue;
    const list = [...turns.values()], name = cwd.endsWith('claude-chat/light') ? '가벼운 대화' : (path.basename(cwd) || dir);
    const s1 = { name, turns: list.length, input: 0, cache: 0, output: 0, big: 0, miss: 0, first: list[0].i + list[0].w + list[0].r, last: 0, at: list[list.length - 1].t };
    list.forEach((x, n) => {
      const ctx = x.i + x.w + x.r;
      s1.input += x.i + x.w; s1.cache += x.r; s1.output += x.o; s1.last = ctx;
      if (ctx > 60000) s1.big += ctx - 60000;            // 길어진 대화가 매번 다시 읽는 몫
      if (n > 0 && x.w > 20000) s1.miss += x.w;          // 중간에 캐시를 새로 쓴 양(캐시 끊김)
      const dd = days[day(x.t)]; if (dd) { dd.input += x.i + x.w; dd.cache += x.r; dd.output += x.o; }
      if (day(x.t) === today) { const h = hours[new Date(x.t).getHours()]; h.input += x.i + x.w; h.cache += x.r; h.output += x.o; }
      if (x.m) { x.m.input += x.i + x.w; x.m.cache += x.r; x.m.output += x.o; x.m.calls++; x.m.name = name; }
    });
    const fo = folders[name] ||= { name, input: 0, cache: 0, output: 0 };
    fo.input += s1.input; fo.cache += s1.cache; fo.output += s1.output;
    sessions.push(s1);
  }
  const sum = k => sessions.reduce((a, x) => a + x[k], 0);
  const light = sessions.filter(x => x.name !== '가벼운 대화');
  const shortHeavy = light.filter(x => x.turns <= 3 && x.first > 20000);
  const waste = { long: sum('big'), miss: sum('miss'), short: shortHeavy.reduce((a, x) => a + x.first, 0) };
  const tips = [];
  const longN = sessions.filter(x => x.last > 50000).length;
  if (longN) tips.push(`입력이 5만 토큰 넘게 길어진 대화가 ${longN}개 있어요. 매 턴 그만큼 다시 읽으니 '정리하고 끝내기'로 새 대화를 시작하면 아껴요.`);
  if (shortHeavy.length) tips.push(`3번 이하로 끝난 폴더 대화가 ${shortHeavy.length}개예요. 프로젝트 파일이 필요 없으면 '가벼운 대화'가 기본 입력이 약 20분의 1이에요.`);
  if (waste.miss > 50000) tips.push('대화 중간에 캐시를 새로 쓴 양이 커요. 잠깐 쉬었다 이어 쓰거나 플러그인·설정을 바꾸면 캐시가 끊겨요. 한 번에 몰아서 하면 아껴요.');
  const all = sum('input') + sum('cache') + sum('output');
  if (all && sum('output') / all > 0.1) tips.push('출력 비중이 커요. 음슴체 짧은 답 규칙(CLAUDE.md)과 ponytail을 켜 두면 줄어요.');
  if (!tips.length) tips.push('눈에 띄는 낭비가 없어요.');
  const top = (o, n) => Object.values(o).sort((a, b) => (b.input + b.output * 5 + b.cache * .1) - (a.input + a.output * 5 + a.cache * .1)).slice(0, n);
  tokCache = { at: Date.now(), data: {
    days: Object.entries(days).map(([d, v]) => ({ d, ...v })),
    total: { input: sum('input'), cache: sum('cache'), output: sum('output'), sessions: sessions.length },
    folders: top(folders, 8),
    sessions: sessions.sort((a, b) => (b.input + b.output * 5 + b.cache * .1) - (a.input + a.output * 5 + a.cache * .1)).slice(0, 5).map(x => ({ name: x.name, turns: x.turns, input: x.input, cache: x.cache, output: x.output, last: x.last, at: x.at })),
    today: { hours, msgs: msgs.filter(m => m.calls).sort((a, b) => (b.input + b.output * 5 + b.cache * .1) - (a.input + a.output * 5 + a.cache * .1)).slice(0, 10).map(({ dir, ...m }) => m) },
    waste, tips } };
  return tokCache.data;
}

// ---- 플러그인 ----
const HOME = homedir();
const USER_SETTINGS = path.join(HOME, '.claude/settings.json');
const readJson = f => { try { return JSON.parse(readFileSync(f, 'utf8')); } catch { return {}; } };
const installedPlugins = () => readJson(path.join(HOME, '.claude/plugins/installed_plugins.json')).plugins || {};
// 폴더별 예외는 settings.local.json에 둔다 (git에 안 올라가는 내 컴퓨터 전용 설정, 우선순위가 가장 높음)
const localSettings = folder => path.join(DEV, folder, '.claude/settings.local.json');
const projectSettings = dir => path.join(dir, '.claude/settings.json');

function plugins() {
  const userOn = readJson(USER_SETTINGS).enabledPlugins || {};
  const dirs = folders().filter(f => f !== '.');
  const mine = [];
  for (const [id, entries] of Object.entries(installedPlugins())) {
    for (const e of entries) {
      // 전체(user)로 깔린 걸 폴더(local)에 또 깔면 기록이 두 줄이 됨 → 한 번만 보여 줌
      if (e.scope === 'local' && entries.some(x => x.scope === 'user')) continue;
      const meta = readJson(path.join(e.installPath, '.claude-plugin/plugin.json'));
      const project = e.scope === 'project' ? path.basename(e.projectPath) : null;
      // 폴더마다 실제로 켜졌는지: 내 컴퓨터 설정 > 프로젝트 설정 > 전체 설정
      const inFolder = {};
      for (const f of dirs) {
        if (project && f !== project) continue;
        const local = readJson(localSettings(f)).enabledPlugins?.[id];
        const proj = readJson(projectSettings(path.join(DEV, f))).enabledPlugins?.[id];
        inFolder[f] = { on: local ?? proj ?? (project ? false : userOn[id] ?? false), override: local ?? null };
      }
      const count = d => { try { return readdirSync(path.join(e.installPath, d)).filter(n => !n.startsWith('.')).length; } catch { return 0; } };
      mine.push({
        id, name: meta.name || id.split('@')[0], description: meta.description || '', version: e.version,
        project, on: project ? null : userOn[id] ?? false, inFolder,
        skills: count('skills'), commands: count('commands'), hooks: existsSync(path.join(e.installPath, 'hooks')),
      });
    }
  }
  return { mine, desktop: desktopPlugins() };
}

// 데스크톱 앱이 계정에서 받아 온 플러그인 (여기서는 읽기만. 켜고 끄기는 데스크톱 앱에서)
function desktopPlugins() {
  const base = path.join(HOME, 'Library/Application Support/Claude/plugin-list');
  const out = [];
  try {
    for (const a of readdirSync(base)) for (const b of readdirSync(path.join(base, a))) {
      for (const p of readJson(path.join(base, a, b, 'plugins.json')).plugins || []) {
        const meta = readJson(path.join(p.installPath, '.claude-plugin/plugin.json'));
        const mcp = readJson(path.join(p.installPath, '.mcp.json'));
        let skills = 0; try { skills = readdirSync(path.join(p.installPath, 'skills')).filter(n => !n.startsWith('.')).length; } catch {}
        out.push({ name: meta.name || p.name, description: meta.description || '', on: !!p.enabled, skills,
                   mcp: Object.keys(mcp.mcpServers || mcp || {}) });
      }
    }
  } catch {}
  return out;
}

// 설정 파일의 enabledPlugins 한 칸만 바꾼다. 바꾸기 전 파일은 backups/에 남긴다.
function setEnabled(file, id, value) {
  let cur = {};
  if (existsSync(file)) {
    const text = readFileSync(file, 'utf8');
    try { cur = JSON.parse(text); } catch { throw new Error(`${file} 을 읽지 못해서 고치지 않았어요.`); }
    const bak = path.join(DATA, 'backups');
    mkdirSync(bak, { recursive: true });
    writeFileSync(path.join(bak, `${path.basename(path.dirname(path.dirname(file)))}-${path.basename(file)}-${Date.now()}`), text);
  }
  cur.enabledPlugins ||= {};
  if (value === null) delete cur.enabledPlugins[id]; else cur.enabledPlugins[id] = value;
  if (!Object.keys(cur.enabledPlugins).length) delete cur.enabledPlugins;
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify(cur, null, 2) + '\n');
}

function setPlugin({ id, folder, value }) {
  const entries = installedPlugins()[id];
  if (!entries) throw new Error('모르는 플러그인');
  if (![true, false, null].includes(value)) throw new Error('잘못된 값');
  const project = entries.find(e => e.scope === 'project');
  if (folder == null) {
    if (project || value === null) throw new Error('잘못된 요청');
    setEnabled(USER_SETTINGS, id, value);
  } else {
    if (!folders().includes(folder) || folder === '.') throw new Error('잘못된 폴더');
    if (project && path.basename(project.projectPath) !== folder) throw new Error('이 플러그인은 그 폴더에 설치돼 있지 않아요');
    // 프로젝트에만 설치된 플러그인은 원래 쓰던 대로 그 폴더 settings.json에서 켜고 끈다
    if (project) setEnabled(projectSettings(project.projectPath), id, value ?? false);
    else {
      // 전체 설정과 같은 값이면 폴더 예외를 지움 → '전체 따르기' 버튼이 따로 필요 없음
      const inherited = readJson(projectSettings(path.join(DEV, folder))).enabledPlugins?.[id] ?? readJson(USER_SETTINGS).enabledPlugins?.[id] ?? false;
      setEnabled(localSettings(folder), id, value === inherited ? null : value);
    }
  }
}

const SECTION = '## 현재 상황';
const WRAP_PROMPT = old => `이 대화를 끝내려고 해. 다음에 새 대화가 이 폴더의 CLAUDE.md만 읽고 바로 이어서 일할 수 있게 "${SECTION}" 칸에 들어갈 내용을 써 줘.
지금 그 칸의 내용:
---
${old || '(비어 있음)'}
---
규칙: 지금 칸의 내용과 이 대화에서 한 일을 합쳐서 최신 상태로 다시 써. 끝난 일·더는 맞지 않는 내용은 빼. 한국어 음슴체(예: "빌드함", "아직 안 함"), 글머리표(-)만, 15줄 이하.
"진행 중인 일", "결정한 것", "안 된 것·확인 못 한 것", "한계", "남은 일(마지막 요청에 답했는지 포함, 첫 할 일부터)" 순서로 쓰고, 바뀐 파일은 경로로 적고, 다음에 필요한 파일 경로·함수 이름·커밋 번호는 대화에 나온 그대로 적어(줄여 쓰지 마).
결정한 것은 이유도 같은 줄에 적어(예: "A 말고 B로 함. 외부 서비스가 필요 없음"). 할지 아직 안 정한 일은 "~할지 정하기"로 적고 할 일처럼 쓰지 마. 제목 줄 없이 내용만 출력하고 다른 말은 하지 마. 도구는 쓰지 마.`;


// 정리를 로컬 모델(Ollama)로 한다: 세션 기록에서 사용자 말과 답 글만 뽑아 보냄(도구 출력은 버림). 실패하면 빈 글 → 호출한 쪽이 Claude로 되돌림.
const LOCAL_MODEL = process.env.WRAP_LOCAL_MODEL || 'gemma4:26b';
function transcriptOf(sessionId) {
  for (const dir of readdirSync(LOGS)) {
    const f = path.join(LOGS, dir, sessionId + '.jsonl');
    if (!existsSync(f)) continue;
    const out = [];
    for (const line of readFileSync(f, 'utf8').split('\n')) {
      let d; try { d = JSON.parse(line); } catch { continue; }
      if (d.isMeta || d.isSidechain || (d.type !== 'user' && d.type !== 'assistant')) continue;
      const c = d.message?.content;
      const t = (typeof c === 'string' ? c : (c || []).filter(b => b.type === 'text').map(b => b.text).join('\n')).trim();
      if (t && !t.startsWith('<')) out.push(`${d.type === 'user' ? '사용자' : 'Claude'}: ${t}`);
    }
    return out.join('\n\n');
  }
  return '';
}
// 로컬 모델은 도구 출력을 못 보니 커밋·바뀐 파일 상태를 따로 붙임(12b·26b가 자주 빠뜨림)
function gitOf(cwd) {
  const g = a => { try { return execFileSync('git', a, { cwd, encoding: 'utf8', timeout: 5000 }).trim(); } catch { return ''; } };
  const st = g(['status', '--short', '--branch']);
  return st ? `git status(브랜치·push 안 한 커밋 수·안 커밋한 파일):\n${st}\n\n최근 커밋:\n${g(['log', '--oneline', '-5'])}\n\npush 안 한 커밋:\n${g(['log', '--oneline', '@{u}..']) || '(없음 또는 원격 없음)'}` : '';
}
async function wrapLocal(sessionId, old, cwd) {
  if (process.env.WRAP_LOCAL === '0') return '';
  const log = transcriptOf(sessionId).slice(-90000); // shortcut: 뒤쪽 9만 자만 봄, 더 긴 대화는 나눠 요약하는 식으로 올릴 것
  if (!log) return '';
  const r = await fetch('http://127.0.0.1:11434/api/chat', {
    method: 'POST', signal: AbortSignal.timeout(300000),
    body: JSON.stringify({ model: LOCAL_MODEL, stream: false, think: false, options: { num_ctx: 65536, temperature: 0.2 },
      messages: [{ role: 'user', content: `${WRAP_PROMPT(old)}\n\n첫 할 일은 이 대화의 마지막 작업에서 이어지는 일로 적어(앞선 대화의 할 일 말고). 바꿨다가 되돌린 것도 결정으로 적어. 아래 git 상태로 커밋·push 안 한 것을 커밋 번호와 함께 적어.\n\n${gitOf(cwd) || '(git 저장소 아님)'}\n\n아래는 이 대화의 기록(도구 출력 제외)이야.\n===\n${log}\n===` }] }),
  });
  const text = ((await r.json()).message?.content || '').trim();
  return /^\s*-/.test(text) ? text : ''; // 글머리표로 시작하지 않으면 실패로 봄
}

// CLAUDE.md에서 '## 현재 상황' 칸만 바꾼다. 다른 내용은 그대로 둔다.
function sectionOf(md) {
  const i = md.indexOf('\n' + SECTION);
  if (i < 0) return { before: md.replace(/\s*$/, '\n\n'), body: '', after: '' };
  const start = i + 1 + SECTION.length;
  const next = md.indexOf('\n## ', start);
  return { before: md.slice(0, i + 1), body: md.slice(start, next < 0 ? md.length : next).replace(/^\n*\(마지막 정리:.*\)\n/, '').trim(), after: next < 0 ? '' : md.slice(next) };
}

async function wrap({ sessionId, folder, model }) {
  if (folder === '.') throw new Error('dev(전체)는 모든 프로젝트가 읽는 곳이라 정리하지 않아요. 프로젝트 폴더에서 해 주세요.');
  const file = path.join(DEV, folder, 'CLAUDE.md');
  const md = existsSync(file) ? readFileSync(file, 'utf8') : `# ${folder}\n`;
  const { before, body, after } = sectionOf('\n' + md);
  const t0 = Date.now(), cmp = !PUBLIC && process.env.WRAP_COMPARE !== '0'; // 시험 기간(0이면 끔): 로컬과 Claude를 둘 다 시켜 Claude 것을 저장하고 둘을 기록에 남김
  const local = await wrapLocal(sessionId, body, path.join(DEV, folder)).catch(() => ''), msLocal = Date.now() - t0;
  let summary = local, r = {}, claude = '';
  if (cmp || !local) {
    r = await runClaude(['-p', WRAP_PROMPT(body), '--resume', sessionId, '--model', model, '--permission-mode', 'default', '--append-system-prompt', STYLE], path.join(DEV, folder));
    claude = (r.result || '').trim();
    if (r.is_error || !claude) { if (!local) throw new Error(claude || '정리하지 못했어요.'); }
    else summary = claude;
  }
  const via = summary === local ? 'local' : 'claude';
  // 혹시 몰라 고치기 전 파일을 남긴다
  if (existsSync(file)) {
    const bak = path.join(DATA, 'backups');
    mkdirSync(bak, { recursive: true });
    writeFileSync(path.join(bak, `${folder}-${Date.now()}.md`), md);
  }
  const today = new Date().toLocaleDateString('sv-SE'); // YYYY-MM-DD
  const next = `${before}${SECTION}\n(마지막 정리: ${today})\n${summary}\n${after ? '\n' + after.replace(/^\n+/, '') : ''}`;
  writeFileSync(file, next.replace(/^\n/, ''));
  // 검증용 기록: 어느 쪽이 정리했는지와 결과를 남김(로컬 정리를 믿을 수 있는지 볼 때 씀)
  if (!PUBLIC) try { appendFileSync(path.join(DATA, 'wrap-log.jsonl'), JSON.stringify({ at: new Date().toISOString(), folder, sessionId, via, compare: cmp, model: LOCAL_MODEL, msLocal, local, claude }) + '\n'); } catch {}
  return { summary, file: `${folder}/CLAUDE.md`, usage: r.usage, cost: r.total_cost_usd };
}

// 설정 창: 로그인 계정과 MCP 연결 상태. claude 명령만 돌려서 토큰 안 씀
function runText(args) {
  return new Promise(resolve => {
    let out = '';
    try {
      const c = spawn(findClaude(), args, { cwd: DEV });
      c.stdout.on('data', d => { out += d; }); c.stderr.on('data', d => { out += d; });
      c.on('error', () => resolve('')); c.on('close', () => resolve(out));
      setTimeout(() => c.kill(), 30000);
    } catch { resolve(''); }
  });
}
// 아이메시지 알림: 받을 주소는 imessage.txt, 끄면 imessage.off 파일을 둠(주소는 남김)
const IMSG = path.join(DATA, 'imessage.txt'), IMSG_OFF = path.join(DATA, 'imessage.off');
function imsg() {
  let to = ''; try { to = readFileSync(IMSG, 'utf8').trim(); } catch {}
  return { to, on: !!to && !existsSync(IMSG_OFF) };
}
function setImsg({ on, to }) {
  to = String(to || '').trim();
  if (to && !/^[\w.+@-]{3,100}$/.test(to)) throw new Error('전화번호(+8210…)나 애플 계정 메일만 쓸 수 있어요');
  if (on && !to) throw new Error('받을 번호나 메일을 먼저 적어 주세요');
  mkdirSync(DATA, { recursive: true });
  if (to) writeFileSync(IMSG, to + '\n');
  if (on) { try { unlinkSync(IMSG_OFF); } catch {} } else writeFileSync(IMSG_OFF, '');
  return imsg();
}
async function settings() {
  const [auth, mcp] = await Promise.all([runText(['auth', 'status']), runText(['mcp', 'list'])]);
  let a = {}; try { a = JSON.parse(auth); } catch {}
  // 'claude.ai Supabase: https://... - ✔ Connected' 꼴의 줄만 읽음
  const servers = mcp.split('\n').map(l => l.match(/^(.+?): (.+) - (.+)$/)).filter(Boolean)
    .map(([, name, url, status]) => ({ name, url, status: status.replace(/^\S+\s*/, ''), ok: status.includes('✔') }));
  return { root: DEV, account: { loggedIn: !!a.loggedIn, email: a.email, plan: a.subscriptionType, method: a.authMethod, expires: a.loginExpiresAt }, mcp: servers, imessage: imsg() };
}

const json = (res, code, obj) => res.writeHead(code, { 'content-type': 'application/json' }).end(JSON.stringify(obj));

const server = http.createServer(async (req, res) => {
  if (!sameOrigin(req)) { res.writeHead(403).end('forbidden'); return; }

  if (req.method === 'GET' && req.url === '/') {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    res.end(readFileSync(path.join(HERE, 'index.html')));
    return;
  }
  if (req.method === 'GET' && req.url === '/folders') {
    res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(folders()));
    return;
  }
  if (req.method === 'GET' && req.url.startsWith('/info?')) {
    const want = String(new URL(req.url, 'http://x').searchParams.get('folder')).normalize();
    const folder = folders().find(f => f.normalize() === want); // 맥 한글 파일 이름은 자모가 풀려 있어 맞춰서 비교
    if (!folder) { res.writeHead(400).end('bad folder'); return; }
    json(res, 200, { ...await folderInfo(folder), desc: skillDescs(folder) }); // 설명은 매번 새로 읽음(파일 읽기뿐이라 가벼움) → 번역이 끝나면 바로 반영
    return;
  }
  if (req.method === 'GET' && req.url === '/plugins') { json(res, 200, plugins()); return; }
  if (req.method === 'POST' && req.url === '/plugins/set') {
    if (req.headers['content-type'] !== 'application/json') { res.writeHead(415).end(); return; }
    try { setPlugin(await readBody(req)); cmdCache.clear(); json(res, 200, plugins()); } catch (e) { json(res, 400, { error: e.message }); }
    return;
  }
  if (req.method === 'POST' && req.url === '/settings/imessage') {
    if (req.headers['content-type'] !== 'application/json') { res.writeHead(415).end(); return; }
    try { json(res, 200, setImsg(await readBody(req))); } catch (e) { json(res, 400, { error: e.message }); }
    return;
  }
  if (req.method === 'GET' && req.url === '/settings') { json(res, 200, await settings()); return; }
  if (req.method === 'GET' && req.url === '/tokens') { json(res, 200, tokens()); return; }
  if (req.method === 'GET' && req.url === '/usage') {
    try { json(res, 200, await usage()); } catch (e) { json(res, 500, { error: e.message }); }
    return;
  }
  if (req.method === 'POST' && req.url === '/wrap') {
    if (req.headers['content-type'] !== 'application/json') { res.writeHead(415).end(); return; }
    let b;
    try { b = await readBody(req); } catch { res.writeHead(400).end('bad json'); return; }
    if (!SESSION_RE.test(b.sessionId || '') || !folders().includes(b.folder) || !MODELS.includes(b.model)) { json(res, 400, { error: '잘못된 요청' }); return; }
    try { json(res, 200, await wrap(b)); } catch (e) { json(res, 500, { error: e.message }); }
    return;
  }
  // 맥 알림 (창이 뒤에 있을 때 화면이 부른다). 토큰과 상관없음. 글은 인자로만 넘겨 스크립트에 섞이지 않게 한다.
  if (req.method === 'POST' && req.url === '/notify') {
    if (req.headers['content-type'] !== 'application/json') { res.writeHead(415).end(); return; }
    let b; try { b = await readBody(req); } catch { res.writeHead(400).end(); return; }
    const t = String(b.title || '').slice(0, 100), m = String(b.body || '').slice(0, 200);
    if (b.mac !== false) spawn('osascript', ['-e', 'on run argv', '-e', 'display notification (item 2 of argv) with title (item 1 of argv) sound name "Glass"', '-e', 'end run', t, m]).on('error', () => {});
    // 폰으로도: imessage.txt에 받을 번호나 애플 계정 메일 한 줄. 없으면 안 보냄.
    const to = imsg().on ? imsg().to : '';
    if (to) spawn('osascript', ['-e', 'on run argv', '-e', 'tell application "Messages" to send (item 2 of argv) to participant (item 1 of argv) of (1st account whose service type = iMessage)', '-e', 'end run', to, `[Claude 터미널] ${t}\n${m}`]).on('error', () => {});
    json(res, 200, { ok: true });
    return;
  }
  if (req.method === 'POST' && req.url === '/perm') {
    if (req.headers['content-type'] !== 'application/json') { res.writeHead(415).end(); return; }
    let b;
    try { b = await readBody(req); } catch { res.writeHead(400).end(); return; }
    const p = pending.get(b.id);
    if (!p) { json(res, 404, { error: '이미 끝난 질문이에요' }); return; }
    pending.delete(b.id);
    const response = b.allow === true ? { behavior: 'allow', updatedInput: p.input }
                                      : { behavior: 'deny', message: '사용자가 거절함. 다른 방법을 찾거나 멈추고 물어볼 것.' };
    p.child.stdin.write(JSON.stringify({ type: 'control_response', response: { subtype: 'success', request_id: b.id, response } }) + '\n');
    json(res, 200, { ok: true });
    return;
  }
  if (req.method === 'POST' && req.url === '/chat') {
    if (req.headers['content-type'] !== 'application/json') { res.writeHead(415).end(); return; }
    let body;
    try { body = await readBody(req); } catch { res.writeHead(400).end('bad json'); return; }
    const { prompt, sessionId, folder = '.', mode = 'default', model = MODELS[0], light = false, mcp = true, agents = false, allow = [], ponytail = 'full' } = body;

    // 입력 검사: 폴더는 ~/dev 안의 목록에 있는 것만, 나머지는 정해진 값만.
    if (typeof prompt !== 'string' || !prompt.trim()) { res.writeHead(400).end('empty'); return; }
    if (!MODELS.includes(model) || (!light && (!folders().includes(folder) || !MODES.includes(mode) || !PONYTAIL.includes(ponytail)))) { res.writeHead(400).end('bad option'); return; }
    if (sessionId && !SESSION_RE.test(sessionId)) { res.writeHead(400).end('bad session'); return; }
    // '이 대화에서 계속 허락'한 규칙들. 예: Bash(npx remotion render …)
    if (!Array.isArray(allow) || allow.length > 50 || !allow.every(r => typeof r === 'string' && RULE_RE.test(r))) { res.writeHead(400).end('bad allow'); return; }

    // 질문은 stdin으로 보내고, 허락 질문(can_use_tool)은 stdout으로 받아 화면에 넘긴다.
    const args = ['-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose', '--model', model,
      ...(light ? lightArgs() : ['--permission-mode', mode, '--append-system-prompt', STYLE, '--permission-prompt-tool', 'stdio', '--tools', agents === true ? CODE_TOOLS + ',Task' : CODE_TOOLS])];
    if (!light && mcp === false) args.push('--strict-mcp-config'); // 외부 연결(MCP) 끄기: 도구를 필요할 때만 불러오므로 아끼는 양은 거의 0 (2026-11-28 측정)
    if (!light && allow.length) args.push('--allowedTools', ...allow);
    if (sessionId) args.push('--resume', sessionId);
    if (light) mkdirSync(LIGHT_DIR, { recursive: true });
    const cwd = light ? LIGHT_DIR : path.join(DEV, folder);

    res.writeHead(200, { 'content-type': 'application/x-ndjson; charset=utf-8', 'cache-control': 'no-cache' });
    let child;
    try { child = spawn(findClaude(), args, { cwd, env: { ...process.env, PONYTAIL_DEFAULT_MODE: ponytail } }); }
    catch (e) { res.end(JSON.stringify({ type: 'error', message: e.message }) + '\n'); return; }
    child.stdin.on('error', () => {});
    child.stdin.write(JSON.stringify({ type: 'user', message: { role: 'user', content: prompt } }) + '\n');

    const mine = new Set();
    let buf = '';
    child.stdout.on('data', d => {
      buf += d;
      const lines = buf.split('\n'); buf = lines.pop();
      for (const line of lines) {
        if (!line.trim()) continue;
        let ev; try { ev = JSON.parse(line); } catch { continue; }
        if (ev.type === 'control_request' && ev.request?.subtype === 'can_use_tool') {
          const r = ev.request;
          pending.set(ev.request_id, { child, input: r.input });
          mine.add(ev.request_id);
          const rule = r.permission_suggestions?.find(x => x.type === 'addRules')?.rules?.[0];
          res.write(JSON.stringify({ type: 'perm', id: ev.request_id, tool: r.display_name || r.tool_name,
            input: r.input, description: r.description || '',
            rule: rule ? (rule.ruleContent ? `${rule.toolName}(${rule.ruleContent})` : rule.toolName) : null }) + '\n');
          continue;
        }
        if (ev.type === 'control_request') continue; // 그 밖의 요청은 쓰지 않음
        res.write(line + '\n');
        if (ev.type === 'result') child.stdin.end(); // 한 턴 끝
      }
    });
    let err = '';
    child.stderr.on('data', d => { err += d; });
    child.on('error', e => res.end(JSON.stringify({ type: 'error', message: e.message }) + '\n'));
    child.on('close', code => {
      for (const id of mine) pending.delete(id);
      if (code && err) res.write(JSON.stringify({ type: 'error', message: err.slice(-2000) }) + '\n');
      res.end();
    });
    // 화면에서 '멈춤'을 누르면 연결이 끊기고, 그때 claude도 끈다.
    res.on('close', () => { if (child.exitCode === null) child.kill('SIGTERM'); });
    return;
  }
  res.writeHead(404).end();
});

server.listen(PORT, '127.0.0.1', () => console.log(`claude-chat: http://localhost:${PORT}`));
