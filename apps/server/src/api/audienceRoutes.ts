import QRCode from 'qrcode';
import { requireDeckAccess } from './access.js';
import type { ApiServices } from './services.js';

export function registerAudienceRoutes(services: ApiServices): void {
  const { audience, auth, collaborators, decks, router } = services;

  router.add('POST', '/api/decks/:id/audience/session', async (req, res) => {
    const context = await auth.requireUser(req);
    await requireDeckAccess(decks, collaborators, req.params.id, context.user, 'edit');
    const deck = await decks.get(req.params.id);
    const access = await audience.createOrResume(deck.meta.id, deck.meta.title, requestOrigin(req, services.config.publicBaseUrl));
    sendJsonNoStore(res, 200, access);
  });

  router.add('GET', '/api/audience/:code/qr.svg', async (req, res) => {
    const session = await audience.sessionForCode(req.params.code);
    if (!session || session.status !== 'open') throw Object.assign(new Error('Audience session not found'), { statusCode: 404 });
    const joinUrl = `${requestOrigin(req, services.config.publicBaseUrl)}/join/${session.code}`;
    const svg = await QRCode.toString(joinUrl, { type: 'svg', margin: 1, errorCorrectionLevel: 'M' });
    res.writeHead(200, {
      'content-type': 'image/svg+xml; charset=utf-8',
      'cache-control': 'no-store',
      'content-length': Buffer.byteLength(svg),
    });
    res.end(svg);
  });

  router.add('GET', '/join', (_req, res) => sendJoinPage(res));
  router.add('GET', '/join/:code', (_req, res) => sendJoinPage(res));
}

function requestOrigin(req: import('../core/http.js').JsonRequest, fallback: string): string {
  const forwardedHost = firstHeader(req.headers['x-forwarded-host']);
  const directHost = firstHeader(req.headers.host);
  const host = forwardedHost || directHost;
  const forwardedProto = firstHeader(req.headers['x-forwarded-proto']);
  const protocol = forwardedProto === 'https' || forwardedProto === 'http'
    ? forwardedProto
    : (req.socket as import('node:tls').TLSSocket).encrypted ? 'https' : 'http';
  if (!host || !/^(?:\[[0-9a-f:]+\]|[a-z0-9.-]+)(?::\d{1,5})?$/i.test(host)) return fallback.replace(/\/$/, '');
  return `${protocol}://${host}`;
}

function firstHeader(value: string | string[] | undefined): string {
  return (Array.isArray(value) ? value[0] : value ?? '').split(',')[0].trim();
}

function sendJsonNoStore(res: import('node:http').ServerResponse, statusCode: number, value: unknown): void {
  const body = JSON.stringify(value);
  res.writeHead(statusCode, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'content-length': Buffer.byteLength(body),
  });
  res.end(body);
}

function sendJoinPage(res: import('node:http').ServerResponse): void {
  const body = JOIN_PAGE;
  res.writeHead(200, {
    'content-type': 'text/html; charset=utf-8',
    'cache-control': 'no-store',
    'content-security-policy': "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self' ws: wss:; img-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'",
    'x-content-type-options': 'nosniff',
    'referrer-policy': 'no-referrer',
    'content-length': Buffer.byteLength(body),
  });
  res.end(body);
}

const JOIN_PAGE = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
  <title>Join presentation</title>
  <style>
    :root{color-scheme:light;--ink:#18212f;--muted:#637083;--line:#d9e0e8;--brand:#16799f;--brand-dark:#105f7d;--surface:#fff;--page:#f3f6f8;--good:#147d52}*{box-sizing:border-box}body{margin:0;min-height:100vh;background:var(--page);color:var(--ink);font:16px/1.45 ui-sans-serif,system-ui,-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif}.shell{width:min(100%,42rem);margin:0 auto;padding:clamp(1rem,4vw,2.5rem)}header{display:flex;align-items:center;justify-content:space-between;gap:1rem;margin-bottom:1.25rem}.brand{font-weight:800;letter-spacing:-.02em}.status{font-size:.82rem;color:var(--muted)}.dot{display:inline-block;width:.55rem;height:.55rem;margin-right:.35rem;border-radius:50%;background:#d79b17}.status.online .dot{background:#20a66a}.card{padding:clamp(1.2rem,5vw,2rem);border:1px solid var(--line);border-radius:1rem;background:var(--surface);box-shadow:0 12px 32px rgba(25,42,62,.08)}h1{margin:0 0 .45rem;font-size:clamp(1.55rem,7vw,2.35rem);line-height:1.12;letter-spacing:-.035em}h2{margin:0 0 1.25rem;font-size:clamp(1.3rem,6vw,2rem);line-height:1.2}.deck{margin:0 0 1.4rem;color:var(--muted)}label{display:block;margin-bottom:.45rem;font-weight:700}input,textarea,button{font:inherit}input,textarea{width:100%;padding:.9rem 1rem;border:1px solid #aeb9c6;border-radius:.65rem;background:#fff;color:var(--ink)}input:focus,textarea:focus,button:focus-visible{outline:3px solid rgba(22,121,159,.25);outline-offset:2px;border-color:var(--brand)}textarea{min-height:7rem;resize:vertical}.primary,.option,.vote{border:0;border-radius:.65rem;cursor:pointer}.primary{width:100%;margin-top:.8rem;padding:.9rem 1rem;background:var(--brand);color:#fff;font-weight:750}.primary:hover{background:var(--brand-dark)}.primary:disabled,.option:disabled{cursor:not-allowed;opacity:.55}.options{display:grid;gap:.7rem}.option{display:flex;align-items:center;gap:.75rem;width:100%;padding:.95rem 1rem;background:#e9f3f7;color:var(--ink);text-align:left;font-weight:700}.option .key{display:grid;place-items:center;flex:0 0 2rem;height:2rem;border-radius:.5rem;background:#fff;color:var(--brand)}.option.selected{background:var(--brand);color:#fff}.message{min-height:1.5rem;margin:.85rem 0 0;color:var(--muted)}.message.error{color:#a12222}.message.good{color:var(--good)}.results{display:grid;gap:.6rem;margin-top:1.25rem}.bar{display:grid;grid-template-columns:minmax(6rem,1fr) minmax(5rem,2fr) auto;gap:.6rem;align-items:center}.track{height:.75rem;overflow:hidden;border-radius:1rem;background:#e7ecf1}.fill{height:100%;border-radius:inherit;background:var(--brand)}.words{display:flex;flex-wrap:wrap;align-items:center;justify-content:center;gap:.6rem;padding:1rem}.word{color:var(--brand);font-weight:750}.questions{display:grid;gap:.7rem;margin-top:1rem}.question{display:grid;grid-template-columns:auto 1fr;gap:.75rem;align-items:start;padding:.85rem;border:1px solid var(--line);border-radius:.7rem}.question.answered{opacity:.55}.vote{min-width:3rem;padding:.45rem;background:#e9f3f7;color:var(--brand);font-weight:800}.closed{padding:.8rem;border-radius:.65rem;background:#f4f0e5;color:#735c1a}.correct{color:var(--good);font-weight:800}.hidden{display:none!important}@media (max-width:420px){.bar{grid-template-columns:1fr auto}.track{grid-column:1/-1;grid-row:2}.shell{padding:.75rem}.card{border-radius:.8rem}}
  </style>
</head>
<body>
  <main class="shell">
    <header><div class="brand">DeckHand Live</div><div class="status" id="status"><span class="dot"></span><span>Connecting</span></div></header>
    <section class="card" id="join-card">
      <h1>Join a presentation</h1><p class="deck">Enter the code shown on the presentation.</p>
      <form id="join-form"><label for="code">Presentation code</label><input id="code" name="code" inputmode="text" autocomplete="off" maxlength="12" required><button class="primary" type="submit">Join</button></form>
      <p class="message" id="join-message" aria-live="polite"></p>
    </section>
    <section class="card hidden" id="interaction" aria-live="polite"></section>
  </main>
  <script>
    (()=>{'use strict';const byId=id=>document.getElementById(id);const joinCard=byId('join-card');const interaction=byId('interaction');const status=byId('status');const message=byId('join-message');const codeInput=byId('code');let socket=null;let state=null;let selected=null;const pathCode=location.pathname.match(/^\\/join\\/([^/]+)/)?.[1]||'';codeInput.value=pathCode;let participant=localStorage.getItem('deckhand-audience-participant');if(!participant){participant=(crypto.randomUUID?.()||Math.random().toString(36).slice(2)+Date.now().toString(36));localStorage.setItem('deckhand-audience-participant',participant)}function setStatus(text,online=false){status.lastElementChild.textContent=text;status.classList.toggle('online',online)}function cleanCode(value){return value.replace(/[^a-z0-9]/gi,'').toUpperCase()}function connect(code){code=cleanCode(code);if(!code)return;socket?.close();setStatus('Connecting');message.textContent='';const url=new URL('/api/audience/ws',location.href);url.protocol=location.protocol==='https:'?'wss:':'ws:';url.searchParams.set('code',code);url.searchParams.set('role','participant');url.searchParams.set('participant',participant);socket=new WebSocket(url);socket.addEventListener('open',()=>{history.replaceState(null,'','/join/'+code);joinCard.classList.add('hidden');interaction.classList.remove('hidden');setStatus('Connected',true)});socket.addEventListener('message',event=>{try{const payload=JSON.parse(event.data);if(payload.type==='state'){state=payload.state;selected=null;render()}else if(payload.type==='error')showMessage(payload.error,true)}catch{showMessage('The presentation sent an invalid update.',true)}});socket.addEventListener('close',()=>{setStatus('Disconnected');if(!state){joinCard.classList.remove('hidden');interaction.classList.add('hidden');message.textContent='Check the code and try again.'}else setTimeout(()=>connect(code),1500)});socket.addEventListener('error',()=>socket.close())}function send(value){if(socket?.readyState===WebSocket.OPEN)socket.send(JSON.stringify(value))}function node(tag,className,text){const value=document.createElement(tag);if(className)value.className=className;if(text!==undefined)value.textContent=text;return value}function showMessage(text,error=false){let target=interaction.querySelector('.message');if(!target){target=node('p','message');interaction.append(target)}target.textContent=text;target.classList.toggle('error',error);target.classList.toggle('good',!error)}function render(){interaction.replaceChildren();const title=node('p','deck',state.deckTitle);interaction.append(title);if(state.status!=='open'){interaction.append(node('div','closed','This presentation has ended.'));return}const active=state.active;if(!active){interaction.append(node('h1','', 'You are connected'));interaction.append(node('p','message','Wait for the presenter to start an interaction.'));return}interaction.append(node('h2','',active.definition.question));if(!active.open)interaction.append(node('div','closed','Responses are closed.'));const type=active.definition.type;if(type==='poll'||type==='quiz')renderOptions(active);else if(type==='word-cloud')renderText(active,'Enter one word or a short phrase',40);else renderQa(active);if(active.showResults)renderResults(active)}function renderOptions(active){const wrap=node('div','options');(active.definition.options||[]).forEach((label,index)=>{const button=node('button','option');button.type='button';button.disabled=!active.open;const key=node('span','key',String.fromCharCode(65+index));button.append(key,node('span','',label));button.addEventListener('click',()=>{selected=index;send({type:'respond',value:index});wrap.querySelectorAll('.option').forEach((item,itemIndex)=>item.classList.toggle('selected',itemIndex===index));showMessage('Response received.')});wrap.append(button)});interaction.append(wrap)}function renderText(active,label,maxLength){const form=node('form');const input=node('input');input.maxLength=maxLength;input.placeholder=label;input.disabled=!active.open;const button=node('button','primary','Send response');button.type='submit';button.disabled=!active.open;form.append(input,button);form.addEventListener('submit',event=>{event.preventDefault();const value=input.value.trim();if(!value)return;send({type:'respond',value});input.value='';showMessage('Response received.')});interaction.append(form)}function renderQa(active){renderText(active,'Ask a question',280);const list=node('div','questions');(active.questions||[]).forEach(item=>{const row=node('div','question'+(item.answered?' answered':''));const vote=node('button','vote','▲ '+item.votes);vote.type='button';vote.disabled=!active.open;vote.setAttribute('aria-label','Vote for question');vote.addEventListener('click',()=>send({type:'vote',questionId:item.id}));row.append(vote,node('div','',item.text));list.append(row)});interaction.append(list)}function renderResults(active){const results=node('div','results');if(active.counts){const max=Math.max(1,...active.counts);active.counts.forEach((count,index)=>{const row=node('div','bar');row.append(node('span','',active.definition.options[index]));const track=node('span','track');const fill=node('span','fill');fill.style.width=(count/max*100)+'%';track.append(fill);row.append(track,node('strong','',String(count)));results.append(row)});if(active.definition.type==='quiz'&&active.revealAnswer&&Number.isInteger(active.definition.correctOption))results.append(node('p','correct','Correct answer: '+active.definition.options[active.definition.correctOption]))}if(active.words){const words=node('div','words');const max=Math.max(1,...active.words.map(item=>item.count));active.words.forEach(item=>{const word=node('span','word',item.text);word.style.fontSize=(1+item.count/max*1.5)+'rem';words.append(word)});results.append(words)}interaction.append(results)}byId('join-form').addEventListener('submit',event=>{event.preventDefault();connect(codeInput.value)});if(pathCode)connect(pathCode);else setStatus('Enter a code')})();
  </script>
</body>
</html>`;
