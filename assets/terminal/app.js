(function () {
  var TerminalCtor = window.Terminal;
  var FitCtor = window.FitAddon && (window.FitAddon.FitAddon || window.FitAddon);
  var YAML = window.jsyaml || window.jsYAML || window.YAML || window['js-yaml'];
  var bridge = window.AndroidBridge || null;

  var $ = function (id) { return document.getElementById(id); };
  var homeEl = $('home'), sessionEl = $('session'), cmdsEl = $('cmds'), sftpEl = $('sftp'), settingsEl = $('settings'), syncEl = $('sync'), appearanceEl = $('appearance'), aboutEl = $('about'), editorEl = $('editor'), pickerEl = $('picker'), errEl = $('errbox');
  var hostListEl = $('hostList'), tabsEl = $('tabs'), termsEl = $('terminals');

  var HOSTS_KEY = 'tabby_hosts', QC_KEY = 'tabby_qc', GH_KEY = 'tabby_gh';
  var hosts = [], commands = [], gh = { token: '', gist: '', file: '' }, CACHE = null;
  var editIndex = -1;
  var sessions = {}, order = [], activeId = null, seq = 0;

  window.__tabbySessionData = window.__tabbySessionData || {};
  window.__tabbySessionExit = window.__tabbySessionExit || {};
  window.__ghCb = window.__ghCb || {};

  function showErr(m) { errEl.style.display = 'block'; errEl.textContent += m + '\n'; }
  function b64ToU8(b64) { var bin = atob(b64), u = new Uint8Array(bin.length); for (var i = 0; i < bin.length; i++) { u[i] = bin.charCodeAt(i); } return u; }
  function strToB64(s) { var u = new TextEncoder().encode(s), bin = ''; for (var i = 0; i < u.length; i++) { bin += String.fromCharCode(u[i]); } return btoa(bin); }
  function b64ToStr(b64) { try { return new TextDecoder().decode(b64ToU8(b64)); } catch (e) { return ''; } }

  // ===== hosts =====
  function loadHosts() { try { hosts = JSON.parse(localStorage.getItem(HOSTS_KEY) || '[]'); } catch (e) { hosts = []; } if (!Array.isArray(hosts)) { hosts = []; } }
  function saveHosts() { try { localStorage.setItem(HOSTS_KEY, JSON.stringify(hosts)); } catch (e) {} }
  function renderHosts() {
    hostListEl.innerHTML = '';
    if (!hosts.length) { hostListEl.innerHTML = '<div class="empty">还没有主机<br/>点右上角「＋ 新建主机」添加你的服务器</div>'; return; }
    hosts.forEach(function (h, idx) {
      var card = document.createElement('div'); card.className = 'hostcard';
      card.innerHTML = '<div class="avatar"></div><div class="info"><div class="name"></div><div class="addr"></div></div>' +
        '<div class="ops"><button class="ico2 sf">📁</button><button class="ico2 ed">✏️</button><button class="ico2 del">🗑</button></div>';
      card.querySelector('.avatar').textContent = (h.name || h.host || '?').trim().charAt(0).toUpperCase();
      card.querySelector('.name').textContent = h.name || (h.user + '@' + h.host);
      card.querySelector('.addr').textContent = h.user + '@' + h.host + ':' + (h.port || 22) + '  ·  ' + (h.auth === 'key' ? '私钥' : '密码');
      card.querySelector('.info').addEventListener('click', function () { openTab('ssh', h); });
      card.querySelector('.sf').addEventListener('click', function (e) { e.stopPropagation(); openSftp(h); });
      card.querySelector('.ed').addEventListener('click', function (e) { e.stopPropagation(); openEditor(idx); });
      card.querySelector('.del').addEventListener('click', function (e) { e.stopPropagation(); if (confirm('删除主机「' + (h.name || h.host) + '」?')) { hosts.splice(idx, 1); saveHosts(); renderHosts(); } });
      hostListEl.appendChild(card);
    });
  }
  function populateGroupList() {
    var dl = $('groupList'); if (!dl) { return; } dl.innerHTML = ''; var seen = {};
    for (var i = 0; i < hosts.length; i++) { var g = (hosts[i].group || '').trim(); if (g && !seen[g]) { seen[g] = 1; var o = document.createElement('option'); o.value = g; dl.appendChild(o); } }
  }
  function openEditor(idx) {
    editIndex = (typeof idx === 'number') ? idx : -1;
    var h = editIndex >= 0 ? hosts[editIndex] : { name: '', host: '', port: 22, user: 'root', auth: 'password', secret: '' };
    $('editorTitle').textContent = editIndex >= 0 ? '编辑主机' : '新建主机';
    $('f_name').value = h.name || ''; $('f_host').value = h.host || ''; $('f_port').value = h.port || 22; $('f_user').value = h.user || 'root';
    $('f_group').value = h.group || ''; populateGroupList();
    $('f_auth').value = h.auth || 'password';
    $('f_pass').value = (h.auth === 'key') ? '' : (h.secret || '');
    $('f_key').value = (h.auth === 'key') ? (h.secret || '') : '';
    syncAuth(); editorEl.classList.remove('hidden');
  }
  function closeEditor() { editorEl.classList.add('hidden'); }
  function syncAuth() { var a = $('f_auth').value; $('pwWrap').classList.toggle('hidden', a === 'key'); $('keyWrap').classList.toggle('hidden', a !== 'key'); }
  $('f_auth').addEventListener('change', syncAuth);
  function saveEditor() {
    var host = $('f_host').value.trim(); if (!host) { alert('请填写主机'); return; }
    var auth = $('f_auth').value;
    var rec = { name: $('f_name').value.trim(), host: host, port: parseInt($('f_port').value, 10) || 22, user: $('f_user').value.trim() || 'root', auth: auth, secret: auth === 'key' ? $('f_key').value : $('f_pass').value, group: $('f_group').value.trim() };
    if (editIndex >= 0) { rec.local = hosts[editIndex].local; rec.gh = hosts[editIndex].gh; hosts[editIndex] = rec; } else { rec.local = true; hosts.push(rec); }
    saveHosts(); renderHosts(); closeEditor();
  }
  $('addHost').addEventListener('click', function () { openEditor(-1); });
  $('editorCancel').addEventListener('click', closeEditor);
  $('editorSave').addEventListener('click', saveEditor);

  // ===== screens =====
  function showOnly(el) { [homeEl, sessionEl, cmdsEl, sftpEl, settingsEl, syncEl, appearanceEl, aboutEl].forEach(function (x) { x.classList.add('hidden'); }); el.classList.remove('hidden'); }
  $('localBtn').addEventListener('click', function () { showOnly(sessionEl); openTab('local', null); });
  $('openSettings').addEventListener('click', function () { showOnly(settingsEl); });
  $('settingsBack').addEventListener('click', function () { showOnly(homeEl); });
  $('goCmds').addEventListener('click', function () { renderCmds(); showOnly(cmdsEl); });
  $('goSync').addEventListener('click', function () { loadGh(); showOnly(syncEl); });
  $('goAppearance').addEventListener('click', function () { renderAppearance(); showOnly(appearanceEl); });
  $('goStorage').addEventListener('click', function () {
    if (bridge && bridge.hasStorageAccess && bridge.hasStorageAccess()) { alert('已授权，可在本地终端 cd /sdcard'); return; }
    alert('将打开系统设置，请开启「所有文件访问权限 / 存储」后再回本地终端 cd /sdcard');
    if (bridge && bridge.requestStorageAccess) { bridge.requestStorageAccess(); }
  });
  $('goAbout').addEventListener('click', function () { showOnly(aboutEl); });
  $('cmdsBack').addEventListener('click', function () { showOnly(settingsEl); });
  $('syncBack').addEventListener('click', function () { showOnly(settingsEl); });
  $('appBack').addEventListener('click', function () { showOnly(settingsEl); });
  $('aboutBack').addEventListener('click', function () { showOnly(settingsEl); });
  $('backBtn').addEventListener('click', function () { showOnly(homeEl); });
  $('newFromSession').addEventListener('click', function () { showOnly(homeEl); });

  // ===== appearance / font =====
  var FONT_KEY = 'tabby_font';
  var fontSettings = { size: 13, family: '"DejaVu Sans Mono", ui-monospace, Menlo, Consolas, monospace', lineHeight: 1.0 };
  function loadFont() { try { var f = JSON.parse(localStorage.getItem(FONT_KEY) || '{}'); if (f.size) { fontSettings.size = f.size; } if (f.family) { fontSettings.family = f.family; } if (f.lineHeight) { fontSettings.lineHeight = f.lineHeight; } } catch (e) {} }
  function saveFont() { try { localStorage.setItem(FONT_KEY, JSON.stringify(fontSettings)); } catch (e) {} }
  function applyFontAll() { for (var k in sessions) { if (!Object.prototype.hasOwnProperty.call(sessions, k)) { continue; } var t = sessions[k].term; try { t.options.fontSize = fontSettings.size; t.options.fontFamily = fontSettings.family; t.options.lineHeight = fontSettings.lineHeight; sessions[k].fit.fit(); } catch (e) {} } }
  function renderAppearance() { $('fontSizeLabel').textContent = fontSettings.size; $('lineHeightLabel').textContent = Number(fontSettings.lineHeight).toFixed(1); $('fontFamily').value = fontSettings.family; }
  $('fontPlus').addEventListener('click', function () { fontSettings.size = Math.min(24, fontSettings.size + 1); saveFont(); renderAppearance(); applyFontAll(); });
  $('fontMinus').addEventListener('click', function () { fontSettings.size = Math.max(9, fontSettings.size - 1); saveFont(); renderAppearance(); applyFontAll(); });
  $('fontFamily').addEventListener('change', function () { fontSettings.family = $('fontFamily').value; saveFont(); applyFontAll(); });
  $('lhPlus').addEventListener('click', function () { fontSettings.lineHeight = Math.min(1.6, Math.round((fontSettings.lineHeight + 0.1) * 10) / 10); saveFont(); renderAppearance(); applyFontAll(); });
  $('lhMinus').addEventListener('click', function () { fontSettings.lineHeight = Math.max(0.9, Math.round((fontSettings.lineHeight - 0.1) * 10) / 10); saveFont(); renderAppearance(); applyFontAll(); });

  // ===== terminals =====
  function theme() { return { background:'#1e1e2e', foreground:'#cdd6f4', cursor:'#a6adc8', selectionBackground:'#45475a', black:'#45475a', red:'#f38ba8', green:'#a6e3a1', yellow:'#f9e2af', blue:'#89b4fa', magenta:'#cba6f7', cyan:'#94e2d5', white:'#bac2de', brightBlack:'#585b70', brightRed:'#f38ba8', brightGreen:'#a6e3a1', brightYellow:'#f9e2af', brightBlue:'#89b4fa', brightMagenta:'#cba6f7', brightCyan:'#94e2d5', brightWhite:'#a6adc8' }; }
  function setActive(id) {
    activeId = id;
    order.forEach(function (t) { var s = sessions[t], on = t === id; s.wrap.classList.toggle('active', on); s.tabEl.classList.toggle('active', on); });
    var s = sessions[id]; if (s) { setTimeout(function () { try { s.fit.fit(); } catch (e) {} try { s.term.textarea.blur(); } catch (e) {} }, 30); }
    renderSuggest();
  }
  function closeTab(id) {
    var s = sessions[id]; if (!s) { return; }
    try { if (bridge && bridge.closeSession) { bridge.closeSession(id); } } catch (e) {}
    try { if (bridge && bridge.localPtyClose) { bridge.localPtyClose(id); } } catch (e) {}
    delete window.__tabbySessionData[id]; delete window.__tabbySessionExit[id];
    try { s.term.dispose(); } catch (e) {}
    s.wrap.remove(); s.tabEl.remove(); delete sessions[id];
    order = order.filter(function (x) { return x !== id; });
    if (activeId === id) { activeId = order.length ? order[order.length - 1] : null; }
    if (order.length) { setActive(activeId); } else { showOnly(homeEl); }
  }
  function openTab(kind, host) {
    showOnly(sessionEl);
    var id = 's' + (++seq) + '_' + Math.random().toString(36).slice(2, 7);
    var title = kind === 'ssh' ? (host.name || (host.user + '@' + host.host)) : '本地终端';
    var tabEl = document.createElement('div'); tabEl.className = 'tab';
    tabEl.innerHTML = '<span class="t"></span><span class="x">✕</span>';
    tabEl.querySelector('.t').textContent = title;
    tabEl.addEventListener('click', function (e) { if (e.target.classList.contains('x')) { closeTab(id); } else { setActive(id); } });
    tabsEl.appendChild(tabEl);
    var wrap = document.createElement('div'); wrap.className = 'termwrap'; termsEl.appendChild(wrap);
    var term = new TerminalCtor({ fontFamily: fontSettings.family, fontSize: fontSettings.size, lineHeight: fontSettings.lineHeight, cursorBlink: true, allowTransparency: true, theme: theme(), scrollback: 5000 });
    var fit = new FitCtor(); term.loadAddon(fit); term.open(wrap); try { fit.fit(); } catch (e) {}
    (function () {
      var _ty = null, _tx = null;
      wrap.addEventListener('touchstart', function (e) { if (e.touches.length === 1) { _ty = e.touches[0].clientY; _tx = e.touches[0].clientX; } }, { passive: true });
      wrap.addEventListener('touchmove', function (e) {
        if (_ty === null || e.touches.length !== 1) { return; }
        var dy = e.touches[0].clientY - _ty, dx = e.touches[0].clientX - _tx;
        if (Math.abs(dy) > 8 && Math.abs(dy) > Math.abs(dx)) {
          var lh = (fontSettings.size * fontSettings.lineHeight) || 18;
          var lines = Math.round(dy / lh);
          if (lines !== 0) { try { term.scrollLines(-lines); } catch (er) {} _ty = e.touches[0].clientY; }
        }
      }, { passive: true });
      wrap.addEventListener('touchend', function () { _ty = null; });
      wrap.addEventListener('wheel', function (e) { try { term.scrollLines(e.deltaY > 0 ? 3 : -3); } catch (er) {} }, { passive: true });
    })();
    sessions[id] = { term: term, fit: fit, wrap: wrap, tabEl: tabEl, line: '', history: [], serverHistory: [], suggest: '', kind: kind, host: host, payload: '', dead: false, localExec: false, localPty: kind === 'local', cwd: '' };
    order.push(id); setActive(id);
    window.__tabbySessionData[id] = function (b64) { try { term.write(b64ToU8(b64)); } catch (e) { term.write(b64); } };
    window.__tabbySessionExit[id] = function () { var st = sessions[id]; if (st) { st.dead = true; st.term.write('\r\n\x1b[33m[连接已断开] 按任意键重连\x1b[0m\r\n'); } };
    term.onData(function (data) {
      var st = sessions[id];
      if (st && st.localPty) { trackInput(id, data); if (bridge && bridge.localPtyWrite) { bridge.localPtyWrite(id, strToB64(data)); } return; }
      if (st && st.localExec) { handleLocalInput(id, data); return; }
      if (st && st.dead) { reconnectSession(id); return; }
      trackInput(id, data);
      if (bridge && bridge.writeSession) { bridge.writeSession(id, strToB64(data)); }
    });
    term.onResize(function (size) {
      if (!sessionEl.classList.contains('hidden') && size.cols > 0 && size.rows > 0) { if (sessions[id] && sessions[id].localPty && bridge && bridge.localPtyResize) { bridge.localPtyResize(id, size.cols, size.rows); } else if (bridge && bridge.resizeSession) { bridge.resizeSession(id, size.cols, size.rows); } }
    });
    term.attachCustomKeyEventHandler(function (e) {
      if (e.type === 'keydown' && e.key === 'Tab') { var st = sessions[id]; if (st && st.suggest && st.suggest.indexOf(st.line) === 0 && st.suggest.length > st.line.length) { acceptSuggest(id); return false; } }
      return true;
    });
    if (!bridge || !bridge.openSession) { term.write('\r\n[原生桥不可用]\r\n'); return; }
    if (kind === 'ssh') {
      var payload = JSON.stringify({ host: host.host, port: host.port || 22, user: host.user || 'root', auth: host.auth || 'password', secret: host.secret || '' });
      sessions[id].payload = payload;
      term.write('\x1b[36m正在连接 ' + (host.user || 'root') + '@' + host.host + ':' + (host.port || 22) + ' ...\x1b[0m\r\n');
      bridge.openSession(id, 'ssh', payload);
      setTimeout(function () { fetchServerContext(id); }, 1800);
    } else {
      sessions[id].localPty = true;
      window.__ptyData[id] = function (b64) { try { var _t = new TextDecoder().decode(b64ToU8(b64)); term.write(_t); var _s = sessions[id]; if (_s) { _s._tail = ((_s._tail || '') + _t).slice(-500); var mm = _s._tail.match(/(\/[^\r\n$]*?) \$ /g); if (mm && mm.length) { var last = mm[mm.length - 1]; var m2 = last.match(/(\/[^\r\n$]*?) \$ /); if (m2) { _s.cwd = m2[1].trim(); } } } } catch (e) {} };
      window.__ptyExit[id] = function () { term.write('\r\n\x1b[33m[会话结束]\x1b[0m\r\n'); };
      window.__ptyReady[id] = function () { if (bridge && bridge.localPtyResize) { bridge.localPtyResize(id, term.cols || 80, term.rows || 24); } };
      if (bridge && bridge.localPtyStart) { bridge.localPtyStart(id, term.cols || 80, term.rows || 24, ''); }
      else { term.write('[PTY 不可用]\r\n'); }
    }
    try { localStorage.setItem('tabby_last', JSON.stringify({ kind: kind, host: host })); } catch (e) {}
  }

  // ===== local terminal: per-command exec (reliable without PTY) =====
  window.__lcData = window.__lcData || {};
  window.__lcDone = window.__lcDone || {};
  window.__lcComp = window.__lcComp || {};
  window.__ptyData = window.__ptyData || {};
  window.__ptyExit = window.__ptyExit || {};
  window.__ptyReady = window.__ptyReady || {};
  function writeLocalPrompt(id) { var s = sessions[id]; if (!s) { return; } s.term.write('\x1b[32m' + (s.cwd || '') + '\x1b[0m $ '); }
  function handleLocalInput(id, data) {
    var s = sessions[id]; if (!s) { return; }
    if (s.running) {
      if (data.indexOf('\x03') >= 0) { s.term.write('^C\r\n'); try { if (bridge && bridge.localKill) { bridge.localKill(id); } } catch (e) {} }
      return;
    }
    for (var i = 0; i < data.length; i++) {
      var ch = data.charAt(i), code = data.charCodeAt(i);
      if (ch === '\r' || ch === '\n') {
        s.term.write('\r\n'); var cmdLine = s.line; if (cmdLine.trim()) { pushHistory(s, cmdLine); }
        s.line = ''; s.suggest = ''; if (id === activeId) { renderSuggest(); }
        runLocalCmd(id, cmdLine);
      } else if (code === 127 || code === 8) {
        if (s.line.length) { s.line = s.line.slice(0, -1); s.term.write('\b \b'); updateSuggest(id); }
      } else if (code === 27) { break; }
      else if (code >= 32) { s.line += ch; s.term.write(ch); updateSuggest(id); }
    }
  }
  function runLocalCmd(id, cmdLine) {
    var s = sessions[id]; if (!s) { return; }
    if (!cmdLine.trim()) { writeLocalPrompt(id); return; }
    if (!bridge || !bridge.localExec) { s.term.write('\x1b[31m[本地执行不可用]\x1b[0m\r\n'); writeLocalPrompt(id); return; }
    var token = 'lc' + Date.now() + Math.random().toString(36).slice(2, 5);
    s.running = token;
    window.__lcData[token] = function (b64) { try { var _t = new TextDecoder().decode(b64ToU8(b64)); _t = _t.replace(/\r?\n/g, '\r\n'); s.term.write(_t); } catch (e) {} };
    window.__lcDone[token] = function (cwdB64) {
      delete window.__lcData[token]; delete window.__lcDone[token];
      s.running = null;
      var cw = ''; try { cw = b64ToStr(cwdB64); } catch (e) {}
      if (cw && cw.charAt(0) === '/') { s.cwd = cw; }
      writeLocalPrompt(id);
    };
    bridge.localExec(id, cmdLine, token);
  }

  function reconnectSession(id) {
    var s = sessions[id]; if (!s || !bridge || !bridge.openSession) { return; }
    s.dead = false; s.line = ''; s.suggest = ''; if (id === activeId) { renderSuggest(); }
    s.term.write('\r\n\x1b[36m[重新连接…]\x1b[0m\r\n');
    try { if (bridge.closeSession) { bridge.closeSession(id); } } catch (e) {}
    if (s.kind === 'ssh' && s.payload) { bridge.openSession(id, 'ssh', s.payload); setTimeout(function () { fetchServerContext(id); }, 1800); }
    else { bridge.openSession(id, 'local', ''); }
  }

  // ===== autocomplete (history + snippets + remote path) =====
  window.__execCb = window.__execCb || {};
  var pathTimers = {};
  var cmdHistory = [];
  try { cmdHistory = JSON.parse(localStorage.getItem('tabby_cmdhist') || '[]'); if (!Array.isArray(cmdHistory)) { cmdHistory = []; } } catch (e) { cmdHistory = []; }
  function saveCmdHistory() { try { localStorage.setItem('tabby_cmdhist', JSON.stringify(cmdHistory)); } catch (e) {} }
  function pushHistory(s, cmd) {
    if (!cmd || !cmd.trim()) { return; }
    var i = s.history.indexOf(cmd); if (i >= 0) { s.history.splice(i, 1); }
    s.history.push(cmd); if (s.history.length > 300) { s.history.shift(); }
    var ci = cmdHistory.indexOf(cmd); if (ci >= 0) { cmdHistory.splice(ci, 1); }
    cmdHistory.push(cmd); if (cmdHistory.length > 400) { cmdHistory.shift(); } saveCmdHistory();
  }
  function trackInput(id, data) {
    var s = sessions[id]; if (!s) { return; }
    for (var i = 0; i < data.length; i++) {
      var code = data.charCodeAt(i), ch = data.charAt(i);
      if (ch === '\r' || ch === '\n') { pushHistory(s, s.line); s.line = ''; }
      else if (code === 127 || code === 8) { s.line = s.line.slice(0, -1); }
      else if (code === 27) { break; }
      else if (code >= 32 && code !== 127) { s.line += ch; }
    }
    updateSuggest(id);
  }
  var sysCmds = [];
  var commonCmds = ['cat','cd','cp','chmod','chown','clear','curl','ping','ps','pwd','pkg','python','find','grep','git','ls','ll','mkdir','mv','rm','rmdir','touch','echo','wget','ssh','scp','sftp','tail','head','less','more','df','du','free','top','htop','kill','killall','ip','ifconfig','netstat','getprop','setprop','dumpsys','am','pm','logcat','date','sleep','whoami','id','uname','env','which','nano','vim','vi','tar','gzip','unzip','zip','node','yes'];
  function loadSysCommands() { if (!bridge || !bridge.listCommands) { return; } try { var cb = 'sys' + Date.now(); window.__lcComp[cb] = function (b64) { delete window.__lcComp[cb]; var t = b64ToStr(b64); if (t) { sysCmds = t.split('\n').map(function (x) { return x.trim(); }).filter(function (x) { return x; }); } }; bridge.listCommands(cb); } catch (e) {} }
  function allCands(s, partial) {
    var out = [];
    var cmdPos = (!partial || partial.indexOf(' ') < 0);
    if (cmdPos) { for (var h = cmdHistory.length - 1; h >= 0; h--) { out.push(cmdHistory[h]); } for (var a = 0; a < commonCmds.length; a++) { out.push(commonCmds[a]); } for (var b = 0; b < sysCmds.length; b++) { out.push(sysCmds[b]); } }
    for (var k = 0; k < commands.length; k++) { if (commands[k].command) { out.push(commands[k].command); } }
    for (var i = s.history.length - 1; i >= 0; i--) { out.push(s.history[i]); }
    for (var j = s.serverHistory.length - 1; j >= 0; j--) { out.push(s.serverHistory[j]); }
    return out;
  }
  function bestCandidate(partial, s) {
    var arr = allCands(s, partial), seen = {};
    for (var i = 0; i < arr.length; i++) {
      var c = arr[i];
      if (!c || c.length <= partial.length || c.slice(0, partial.length) !== partial) { continue; }
      if (seen[c]) { continue; }
      seen[c] = 1; return c;
    }
    return null;
  }
  function updateSuggest(id) {
    var s = sessions[id]; if (!s) { return; }
    var partial = s.line;
    if (!partial.trim()) { s.suggest = ''; if (id === activeId) { renderSuggest(); } return; }
    s.suggest = bestCandidate(partial, s) || '';
    if (id === activeId) { renderSuggest(); }
    if (partial.indexOf('/') >= 0 || partial.charAt(0) === '~' || partial.charAt(0) === '.') { schedulePath(id, partial); }
    if ((s.localExec || s.localPty) && partial.length > 0) { localPathComplete(id, partial); }
  }
  function renderSuggest() {
    var el = $('suggest');
    var s = activeId && sessions[activeId];
    if (!s || !s.suggest || s.suggest.length <= s.line.length || s.suggest.indexOf(s.line) !== 0) { el.classList.add('hidden'); el.innerHTML = ''; return; }
    el.innerHTML = '<span>↳</span><span class="rest"></span><span class="hint">Tab 补全</span>';
    el.querySelector('.rest').textContent = s.line + s.suggest.slice(s.line.length);
    el.classList.remove('hidden');
  }
  function acceptSuggest(id) {
    var s = sessions[id]; if (!s || !s.suggest) { return; }
    if (s.suggest.indexOf(s.line) !== 0) { s.suggest = ''; return; }
    var rest = s.suggest.slice(s.line.length); if (!rest) { return; }
    s.line = s.suggest;
    if (s.localExec) { try { s.term.write(rest); } catch (e) {} }
    else if (s.localPty) { if (bridge && bridge.localPtyWrite) { bridge.localPtyWrite(id, strToB64(rest)); } }
    else if (bridge && bridge.writeSession) { bridge.writeSession(id, strToB64(rest)); }
    s.suggest = ''; if (id === activeId) { renderSuggest(); }
  }
  $('suggest').addEventListener('click', function () { if (activeId) { acceptSuggest(activeId); } });
  function fetchServerContext(id) {
    if (!bridge || !bridge.execOnSession) { return; }
    var cmd = 'echo "##PWD##"; pwd 2>/dev/null; echo "##HIST##"; tail -n 400 ~/.bash_history 2>/dev/null; tail -n 400 ~/.ash_history 2>/dev/null';
    var cb = 'ex' + Date.now();
    window.__execCb[cb] = function (errb, datab) { delete window.__execCb[cb]; if (b64ToStr(errb)) { return; } parseServerContext(id, b64ToStr(datab)); };
    bridge.execOnSession(id, cmd, cb);
  }
  function parseServerContext(id, out) {
    var s = sessions[id]; if (!s) { return; }
    var hist = [], inHist = false;
    String(out).split('\n').forEach(function (line) {
      if (line.indexOf('##HIST##') >= 0) { inHist = true; return; }
      if (line.indexOf('##PWD##') >= 0) { return; }
      if (inHist && line.trim()) { hist.push(line); }
    });
    s.serverHistory = hist.slice(-400);
    updateSuggest(id);
  }
  function shq(x) { return "'" + String(x).replace(/'/g, "'\\''") + "'"; }
  function schedulePath(id, partial) {
    clearTimeout(pathTimers[id]);
    pathTimers[id] = setTimeout(function () { remotePathComplete(id, partial); }, 220);
  }
  function remotePathComplete(id, partial) {
    if (!bridge || !bridge.execOnSession) { return; }
    var idx = partial.lastIndexOf('/');
    var dir = idx >= 0 ? partial.slice(0, idx + 1) : '';
    var base = idx >= 0 ? partial.slice(idx + 1) : partial;
    var search = (dir + base + '*').replace(/^~/, '$HOME');
    var cmd = 'ls -1d ' + shq(search) + ' 2>/dev/null | head -n 1';
    var cb = 'px' + Date.now();
    window.__execCb[cb] = function (errb, datab) {
      delete window.__execCb[cb];
      var s = sessions[id]; if (!s || s.line !== partial) { return; }
      if (b64ToStr(errb)) { return; }
      var out = b64ToStr(datab).trim();
      if (out && out.length > partial.length && out.slice(0, partial.length) === partial) { s.suggest = out; if (id === activeId) { renderSuggest(); } }
    };
    bridge.execOnSession(id, cmd, cb);
  }

  // ===== keyboard bar =====
  var SEQ = { esc:'\x1b', tab:'\t', left:'\x1b[D', right:'\x1b[C', up:'\x1b[A', down:'\x1b[B', 'ctrl-c':'\x03', 'ctrl-d':'\x04', 'ctrl-l':'\x0c' };
  function sendActive(str) {
    var s = activeId && sessions[activeId]; if (!s) { return false; }
    if (s.localPty) { try { s.term.textarea.blur(); } catch (e) {} if (str === '\t' && s.suggest && s.suggest.indexOf(s.line) === 0 && s.suggest.length > s.line.length) { acceptSuggest(activeId); return true; } if (bridge && bridge.localPtyWrite) { bridge.localPtyWrite(activeId, strToB64(str)); } return true; }
    if (s.localExec) {
      try { s.term.focus(); } catch (e) {}
      if (s.running) { if (str === '\x03') { s.term.write('^C\r\n'); try { if (bridge && bridge.localKill) { bridge.localKill(activeId); } } catch (e) {} } return true; }
      if (str === '\t' && s.suggest && s.suggest.indexOf(s.line) === 0 && s.suggest.length > s.line.length) { acceptSuggest(activeId); return true; }
      return true;
    }
    if (!bridge || !bridge.writeSession) { return false; }
    bridge.writeSession(activeId, strToB64(str)); s.term.focus(); return true;
  }
  Array.prototype.forEach.call(document.querySelectorAll('#kbbar button[data-seq],#kbbar button[data-send]'), function (btn) {
    btn.addEventListener('click', function () { if (btn.dataset.seq) { sendActive(SEQ[btn.dataset.seq] || ''); } else if (btn.dataset.send) { sendActive(btn.dataset.send); } });
  });
  $('copyBtn').addEventListener('click', function () { var s = activeId && sessions[activeId]; if (!s) { return; } var sel = s.term.getSelection(); if (sel) { if (bridge && bridge.setClipboard) { bridge.setClipboard(sel); } s.term.clearSelection(); } });
  $('pasteBtn').addEventListener('click', function () { if (!activeId) { return; } var txt = (bridge && bridge.getClipboard) ? bridge.getClipboard() : ''; if (txt) { sendActive(txt); } });

  // ===== quick commands =====
  function loadCommands() { try { commands = JSON.parse(localStorage.getItem(QC_KEY) || '[]'); } catch (e) { commands = []; } if (!Array.isArray(commands)) { commands = []; } }
  function saveCommands() { try { localStorage.setItem(QC_KEY, JSON.stringify(commands)); } catch (e) {} }
  function renderCmds() {
    var list = $('cmdList'); list.innerHTML = '';
    var q = ($('cmdSearch') ? ($('cmdSearch').value || '') : '').toLowerCase();
    if (!commands.length) { var e0 = document.createElement('div'); e0.className = 'empty'; e0.textContent = '\u8fd8\u6ca1\u6709\u547d\u4ee4\uff0c\u70b9\u300c\uff0b \u6dfb\u52a0\u300d\u6216\u4ece Gist\u300c\u4e0b\u8f7d\u914d\u7f6e\u300d'; list.appendChild(e0); return; }
    var items = [];
    commands.forEach(function (c, i) { if (!q || (((c.name || '') + ' ' + (c.command || '')).toLowerCase().indexOf(q) >= 0)) { items.push({ c: c, i: i }); } });
    if (!items.length) { var e1 = document.createElement('div'); e1.className = 'empty'; e1.textContent = '\u65e0\u5339\u914d\u547d\u4ee4'; list.appendChild(e1); return; }
    items.forEach(function (it) {
      var c = it.c, i = it.i;
      var row = document.createElement('div'); row.className = 'cmdrow';
      row.innerHTML = '<div class="ci"><div class="cn"></div><div class="cc"></div></div><div class="ops"><button class="ico2 cp"></button><button class="ico2 ed"></button><button class="ico2 del"></button></div>';
      row.querySelector('.cn').textContent = c.name || '(\u672a\u547d\u540d)';
      row.querySelector('.cc').textContent = c.command || '';
      row.querySelector('.cp').textContent = '\ud83d\udccb';
      row.querySelector('.ed').textContent = '\u270f\ufe0f';
      row.querySelector('.del').textContent = '\ud83d\uddd1';
      row.querySelector('.cp').addEventListener('click', function () { if (bridge && bridge.setClipboard) { bridge.setClipboard(c.command || ''); } if (bridge && bridge.toast) { bridge.toast('\u5df2\u590d\u5236'); } });
      row.querySelector('.ed').addEventListener('click', function () { editCommand(i); });
      row.querySelector('.del').addEventListener('click', function () { confirmDialog('\u5220\u9664\u547d\u4ee4\u300c' + (c.name || '') + '\u300d?', function () { commands.splice(i, 1); saveCommands(); renderCmds(); }); });
      list.appendChild(row);
    });
  }
  function addCommand() { openCmdEditor(-1); }
  function editCommand(i) { openCmdEditor(i); }
  $('addCmd').addEventListener('click', addCommand);
  $('cmdBtn').addEventListener('click', function () { if (!activeId) { alert('请先打开一个会话'); return; } openPicker(); });

  function openPicker() {
    var inp = $('pickSearch'); if (inp) { inp.value = ''; }
    renderPicker('');
    pickerEl.classList.remove('hidden');
    if (inp) { setTimeout(function () { try { inp.focus(); } catch (e) {} }, 60); }
  }
  function renderPicker(q) {
    var list = $('pickerList'); list.innerHTML = '';
    q = (q || '').toLowerCase();
    var visible = commands.filter(function (c) { return !c.hidden; });
    if (q) { visible = visible.filter(function (c) { return (((c.name || '') + ' ' + (c.command || '')).toLowerCase().indexOf(q) >= 0); }); }
    if (!visible.length) { var e = document.createElement('div'); e.className = 'pick'; var pn = document.createElement('div'); pn.className = 'pn'; pn.textContent = q ? '\u65e0\u5339\u914d\u547d\u4ee4' : '\u6682\u65e0\u547d\u4ee4\uff0c\u8bf7\u5148\u5230\u300c\u547d\u4ee4\u5e93 / \u540c\u6b65\u300d\u6dfb\u52a0\u6216\u540c\u6b65'; e.appendChild(pn); list.appendChild(e); return; }
    visible.forEach(function (c) {
      var d = document.createElement('div'); d.className = 'pick';
      d.innerHTML = '<div class="pn"></div><div class="pc"></div>';
      d.querySelector('.pn').textContent = (c.group ? '[' + c.group + '] ' : '') + (c.name || '(\u672a\u547d\u540d)');
      d.querySelector('.pc').textContent = c.command || '';
      d.addEventListener('click', function () { pickerEl.classList.add('hidden'); sendActive((c.command || '') + (c.appendCR === false ? '' : '\r')); });
      list.appendChild(d);
    });
  }
  pickerEl.addEventListener('click', function (e) { if (e.target === pickerEl) { pickerEl.classList.add('hidden'); } });

  // ===== gist sync =====
  function loadGh() { try { gh = JSON.parse(localStorage.getItem(GH_KEY) || '{}'); } catch (e) { gh = {}; } gh = gh || {}; $('s_token').value = gh.token || ''; $('s_gist').value = gh.gist || ''; $('s_file').value = gh.file || ''; }
  function readGh() { gh = { token: $('s_token').value.trim(), gist: $('s_gist').value.trim(), file: $('s_file').value.trim() }; try { localStorage.setItem(GH_KEY, JSON.stringify(gh)); } catch (e) {} }
  function setStatus(m) { $('syncStatus').textContent = m; }

  // Tabby "Quick Commands" (tabby-quick-cmds) stores data under config.qc:
  //   qc.cmds:   [ { name, text, appendCR, group?, hidden?, ... } ]
  //   qc.groups: [ { name, cmds: [ ...same item shape... ] } ]
  function qcItem(it, groupName) {
    if (!it || typeof it.text !== 'string') { return null; }
    return { name: it.name || it.text.trim().slice(0, 28), command: it.text, appendCR: it.appendCR !== false, hidden: !!it.hidden, group: it.group || groupName || '' };
  }
  function extractQc(cfg) {
    var out = [];
    var qc = cfg && cfg.qc;
    if (qc && typeof qc === 'object') {
      if (Array.isArray(qc.cmds)) { qc.cmds.forEach(function (it) { var c = qcItem(it, ''); if (c) { out.push(c); } }); }
      if (Array.isArray(qc.groups)) { qc.groups.forEach(function (g) { if (g && Array.isArray(g.cmds)) { g.cmds.forEach(function (it) { var c = qcItem(it, g.name); if (c) { out.push(c); } }); } }); }
    }
    if (!out.length) {
      (function walk(n) {
        if (Array.isArray(n)) { n.forEach(walk); return; }
        if (n && typeof n === 'object') {
          if (typeof n.text === 'string' && typeof n.name === 'string' && ('appendCR' in n || 'shortcut' in n)) { var c = qcItem(n, ''); if (c) { out.push(c); } }
          for (var k in n) { if (Object.prototype.hasOwnProperty.call(n, k)) { walk(n[k]); } }
        }
      })(cfg);
    }
    return out;
  }
  function pickFile(files) {
    var names = Object.keys(files);
    var y = names.filter(function (n) { return /\.ya?ml$/i.test(n); });
    if (y.length) { return y[0]; }
    if (gh.file && files[gh.file]) { return gh.file; }
    var cfg = names.filter(function (n) { return /config|tabby/i.test(n) && /\.(json|txt)$/i.test(n); });
    return (cfg[0]) || names[0];
  }

  function doDownload() {
    readGh();
    if (!gh.token || !gh.gist) { setStatus('请填写 Token 和 Gist ID'); return; }
    if (!bridge || !bridge.ghGet) { setStatus('原生桥不可用'); return; }
    setStatus('下载中…');
    var cb = 'gh' + Date.now();
    window.__ghCb[cb] = function (errb, datab) {
      delete window.__ghCb[cb];
      var err = b64ToStr(errb); if (err) { setStatus('失败: ' + err); return; }
      var gist; try { gist = JSON.parse(b64ToStr(datab)); } catch (e) { setStatus('解析响应失败'); return; }
      var files = gist.files || {};
      var fname = pickFile(files);
      if (!fname) { setStatus('Gist 中没有文件'); return; }
      var content = files[fname].content;
      if (files[fname].truncated) { setStatus('文件过大被截断，暂不支持'); return; }
      CACHE = { filename: fname, yaml: content };
      try {
        var cfg = YAML.load(content) || {};
        var out = extractQc(cfg);
        var seen = {}; var uniq = [];
        out.forEach(function (c) { var k = c.name + '\u0000' + c.command; if (!seen[k]) { seen[k] = 1; uniq.push(c); } });
        commands = uniq; saveCommands(); renderCmds();
        // also import SSH hosts from desktop config.profiles
        var importedHosts = 0;
        var groupMap = {};
        if (Array.isArray(cfg.groups)) { cfg.groups.forEach(function (g) { if (g && g.id) { groupMap[g.id] = g.name; } }); }
        if (Array.isArray(cfg.profiles)) {
          var localKeep = hosts.filter(function (h) { return h && h.local === true; });
          var gistHosts = [];
          cfg.profiles.forEach(function (p) {
            if (!p || p.type !== 'ssh' || !p.options || !p.options.host) { return; }
            var gname = p.group ? (groupMap[p.group] || p.group) : '';
            gistHosts.push({ name: p.name || p.options.host, host: p.options.host, port: p.options.port || 22, user: p.options.user || 'root', auth: 'password', secret: '', group: gname, gh: true });
          });
          hosts = localKeep.concat(gistHosts);
          importedHosts = gistHosts.length;
          saveHosts(); renderHosts();
        }
        var msg = '已从 ' + fname + ' 同步 ' + commands.length + ' 条命令';
        if (importedHosts) { msg += '，导入 ' + importedHosts + ' 个主机'; }
        if (!commands.length && !importedHosts) { msg += '（未找到 qc 命令；顶层键: ' + Object.keys(cfg).join(', ') + '）'; }
        setStatus(msg);
      } catch (e) { setStatus('YAML 解析失败: ' + e.message); }
    };
    bridge.ghGet(gh.token, gh.gist, cb);
  }

  function doUpload() {
    readGh();
    if (!gh.token || !gh.gist) { setStatus('请填写 Token 和 Gist ID'); return; }
    if (!CACHE) { setStatus('请先「下载配置」一次再上传'); return; }
    if (!bridge || !bridge.ghPatch) { setStatus('原生桥不可用'); return; }
    var cfg; try { cfg = YAML.load(CACHE.yaml) || {}; } catch (e) { setStatus('YAML 解析失败: ' + e.message); return; }
    if (!cfg.qc || typeof cfg.qc !== 'object') { cfg.qc = {}; }
    if (!Array.isArray(cfg.qc.cmds)) { cfg.qc.cmds = []; }
    if (!Array.isArray(cfg.qc.groups)) { cfg.qc.groups = []; }
    var byName = {};
    cfg.qc.cmds.forEach(function (it) { if (it && it.name) { byName[it.name] = it; } });
    cfg.qc.groups.forEach(function (g) { if (g && Array.isArray(g.cmds)) { g.cmds.forEach(function (it) { if (it && it.name) { byName[it.name] = it; } }); } });
    var ourNames = {};
    commands.forEach(function (c) {
      ourNames[c.name] = 1;
      var ex = byName[c.name];
      if (ex) { ex.text = c.command; ex.appendCR = c.appendCR !== false; if (c.group) { ex.group = c.group; } }
      else { cfg.qc.cmds.push({ name: c.name, text: c.command, appendCR: c.appendCR !== false }); }
    });
    cfg.qc.cmds = cfg.qc.cmds.filter(function (it) { return it && it.name && ourNames[it.name]; });
    var content; try { content = YAML.dump(cfg); } catch (e) { setStatus('序列化失败: ' + e.message); return; }
    setStatus('上传中…');
    var cb = 'gh' + Date.now();
    window.__ghCb[cb] = function (errb) {
      delete window.__ghCb[cb]; var err = b64ToStr(errb);
      if (err) { setStatus('上传失败: ' + err); return; }
      CACHE.yaml = content; setStatus('已上传 ' + commands.length + ' 条命令，桌面端「下载」即同步');
    };
    bridge.ghPatch(gh.token, gh.gist, CACHE.filename, content, cb);
  }
  $('dlBtn').addEventListener('click', doDownload);
  $('ulBtn').addEventListener('click', doUpload);

  // ===== layout / back =====
  function refit() { if (sessionEl.classList.contains('hidden')) { return; } var s = activeId && sessions[activeId]; if (s) { try { s.fit.fit(); } catch (e) {} } }
  window.addEventListener('resize', refit);
  if (window.ResizeObserver) { new ResizeObserver(refit).observe(termsEl); }
  window.__tabbyAndroidBack = function () {
    if (!$('sfEditor').classList.contains('hidden')) { $('sfEditor').classList.add('hidden'); return true; }
    if (!$('sfAction').classList.contains('hidden')) { $('sfAction').classList.add('hidden'); return true; }
    if (!pickerEl.classList.contains('hidden')) { pickerEl.classList.add('hidden'); return true; }
    if (!editorEl.classList.contains('hidden')) { closeEditor(); return true; }
    if (!appearanceEl.classList.contains('hidden')) { showOnly(settingsEl); return true; }
    if (!aboutEl.classList.contains('hidden')) { showOnly(settingsEl); return true; }
    if (!syncEl.classList.contains('hidden')) { showOnly(settingsEl); return true; }
    if (!cmdsEl.classList.contains('hidden')) { showOnly(settingsEl); return true; }
    if (!settingsEl.classList.contains('hidden')) { showOnly(homeEl); return true; }
    if (!sftpEl.classList.contains('hidden')) { if (sfId && bridge && bridge.sftpClose) { bridge.sftpClose(sfId); } sfId = null; showOnly(homeEl); return true; }
    if (!sessionEl.classList.contains('hidden')) { showOnly(homeEl); return true; }
    return false;
  };

  // ===== sftp =====
  window.__sfCb = window.__sfCb || {};
  var sfId = null, sfPath = '/', sfHost = null, sfSeq = 0;
  function sfJoin(dir, name) { if (!dir || dir === '/') { return '/' + name; } return dir.replace(/\/$/, '') + '/' + name; }
  function sfParent(p) { if (!p || p === '/') { return '/'; } p = p.replace(/\/$/, ''); var i = p.lastIndexOf('/'); if (i <= 0) { return '/'; } return p.substring(0, i); }
  function sfFmt(n) { n = n || 0; if (n < 1024) { return n + 'B'; } if (n < 1048576) { return (n / 1024).toFixed(1) + 'K'; } if (n < 1073741824) { return (n / 1048576).toFixed(1) + 'M'; } return (n / 1073741824).toFixed(1) + 'G'; }
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>]/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]; }); }
  function openSftp(host) {
    if (!bridge || !bridge.sftpConnect) { alert('原生桥不可用'); return; }
    sfHost = host; sfPath = '/'; showOnly(sftpEl);
    $('sftpTitle').textContent = 'SFTP · ' + (host.name || host.host);
    $('sftpList').innerHTML = '<div class="empty">连接中…</div>'; $('sftpPath').textContent = '/';
    sfId = 'sf' + (++sfSeq) + '_' + Math.random().toString(36).slice(2, 6);
    var payload = JSON.stringify({ host: host.host, port: host.port || 22, user: host.user || 'root', auth: host.auth || 'password', secret: host.secret || '' });
    var cb = 'sc' + Date.now();
    window.__sfCb[cb] = function (errb) { delete window.__sfCb[cb]; var err = b64ToStr(errb); if (err) { $('sftpList').innerHTML = '<div class="empty">连接失败: ' + esc(err) + '</div>'; return; } sfList('/'); };
    bridge.sftpConnect(sfId, payload, cb);
  }
  function sfList(path) {
    if (!bridge || !bridge.sftpList) { return; }
    var cb = 'sl' + Date.now();
    window.__sfCb[cb] = function (errb, datab) { delete window.__sfCb[cb]; var err = b64ToStr(errb); if (err) { $('sftpList').innerHTML = '<div class="empty">' + esc(err) + '</div>'; return; } sfPath = path; $('sftpPath').textContent = path; renderSftp(JSON.parse(b64ToStr(datab) || '[]')); };
    bridge.sftpList(sfId, path, cb);
  }
  function renderSftp(entries) {
    var list = $('sftpList'); list.innerHTML = '';
    entries.sort(function (a, b) { if (a.dir !== b.dir) { return a.dir ? -1 : 1; } return a.name.localeCompare(b.name); });
    if (!entries.length) { list.innerHTML = '<div class="empty">空目录</div>'; }
    entries.forEach(function (e) {
      var row = document.createElement('div'); row.className = 'cmdrow';
      row.innerHTML = '<div class="ci"><div class="cn"></div><div class="cc"></div></div>';
      row.querySelector('.cn').textContent = (e.dir ? '📁 ' : '📄 ') + e.name;
      row.querySelector('.cc').textContent = e.dir ? '目录' : sfFmt(e.size);
      var lp = null, fired = false;
      row.addEventListener('touchstart', function () { fired = false; lp = setTimeout(function () { fired = true; openSfAction(e.name, e.dir); }, 480); });
      row.addEventListener('touchmove', function () { if (lp) { clearTimeout(lp); lp = null; } });
      row.addEventListener('touchend', function () { if (lp) { clearTimeout(lp); lp = null; } });
      row.addEventListener('click', function () { if (fired) { fired = false; return; } if (e.dir) { sfList(sfJoin(sfPath, e.name)); } else { sfEdit(e.name); } });
      list.appendChild(row);
    });
  }
  function actItem(list, label, danger, fn) {
    var d = document.createElement('div'); d.className = 'act' + (danger ? ' danger' : '');
    d.textContent = label;
    d.addEventListener('click', function () { $('sfAction').classList.add('hidden'); fn(); });
    list.appendChild(d);
  }
  function openSfAction(name, isDir) {
    var list = $('sfActionList'); list.innerHTML = '';
    if (isDir) { actItem(list, '打开', false, function () { sfList(sfJoin(sfPath, name)); }); }
    else { actItem(list, '下载', false, function () { sfDownload(name); }); actItem(list, '编辑', false, function () { sfEdit(name); }); }
    actItem(list, '重命名', false, function () { sfRename(name); });
    actItem(list, '权限 (chmod)', false, function () { sfChmod(name); });
    actItem(list, '删除', true, function () { if (confirm('删除 ' + name + ' ?')) { sfRm(name); } });
    actItem(list, '取消', false, function () { });
    $('sfAction').classList.remove('hidden');
  }
  $('sfAction').addEventListener('click', function (e) { if (e.target === $('sfAction')) { $('sfAction').classList.add('hidden'); } });
  function sfDownload(name) {
    var cb = 'sd' + Date.now();
    window.__sfCb[cb] = function (errb, datab) { delete window.__sfCb[cb]; var err = b64ToStr(errb); if (err) { alert('下载失败: ' + err); return; } alert('已下载: ' + b64ToStr(datab)); };
    bridge.sftpDownload(sfId, sfJoin(sfPath, name), cb);
  }
  function sfRm(name) {
    var cb = 'sr' + Date.now();
    window.__sfCb[cb] = function (errb) { delete window.__sfCb[cb]; var err = b64ToStr(errb); if (err) { alert('删除失败: ' + err); return; } sfList(sfPath); };
    bridge.sftpRm(sfId, sfJoin(sfPath, name), cb);
  }
  function sfRename(name) {
    var nn = prompt('重命名为', name); if (!nn || nn === name) { return; }
    var cb = 'sv' + Date.now();
    window.__sfCb[cb] = function (errb) { delete window.__sfCb[cb]; var err = b64ToStr(errb); if (err) { alert('重命名失败: ' + err); return; } sfList(sfPath); };
    bridge.sftpRename(sfId, sfJoin(sfPath, name), sfJoin(sfPath, nn), cb);
  }
  function sfChmod(name) {
    var mode = prompt('权限（八进制，如 644 / 755）', '644'); if (!mode) { return; }
    if (!/^[0-7]{3,4}$/.test(mode.trim())) { alert('请输入八进制权限，如 644'); return; }
    var cb = 'sc' + Date.now();
    window.__sfCb[cb] = function (errb) { delete window.__sfCb[cb]; var err = b64ToStr(errb); if (err) { alert('修改权限失败: ' + err); return; } alert('已修改权限 ' + mode); sfList(sfPath); };
    bridge.sftpChmod(sfId, sfJoin(sfPath, name), mode.trim(), cb);
  }
  var sfEditPath = null;
  function sfEdit(name) {
    var p = sfJoin(sfPath, name);
    var cb = 'se' + Date.now();
    window.__sfCb[cb] = function (errb, datab) {
      delete window.__sfCb[cb]; var err = b64ToStr(errb);
      if (err) { alert('读取失败: ' + err); return; }
      sfEditPath = p; $('sfEditTitle').textContent = name;
      var ta = $('sfEditArea'); ta.value = b64ToStr(datab); ta.scrollTop = 0;
      $('sfEditor').classList.remove('hidden');
      setTimeout(sfUpdateGutter, 0);
    };
    bridge.sftpRead(sfId, p, cb);
  }
  $('sfEditCancel').addEventListener('click', function () { $('sfEditor').classList.add('hidden'); sfEditPath = null; });
  function sfUpdateGutter() {
    var ta = $('sfEditArea'), g = $('sfEditGutter');
    var n = ta.value.split('\n').length; var s = '';
    for (var i = 1; i <= n; i++) { s += i + '\n'; }
    g.textContent = s; g.scrollTop = ta.scrollTop;
  }
  $('sfEditArea').addEventListener('input', sfUpdateGutter);
  $('sfEditArea').addEventListener('scroll', function () { $('sfEditGutter').scrollTop = $('sfEditArea').scrollTop; });
  $('sfEditSave').addEventListener('click', function () {
    if (!sfEditPath) { return; }
    var content = $('sfEditArea').value;
    var cb = 'sw' + Date.now();
    window.__sfCb[cb] = function (errb) { delete window.__sfCb[cb]; var err = b64ToStr(errb); if (err) { alert('保存失败: ' + err); return; } $('sfEditor').classList.add('hidden'); sfEditPath = null; alert('已保存'); sfList(sfPath); };
    bridge.sftpWrite(sfId, sfEditPath, content, cb);
  });
  $('sftpBack').addEventListener('click', function () { if (sfId && bridge && bridge.sftpClose) { bridge.sftpClose(sfId); } sfId = null; showOnly(homeEl); });
  $('sftpUp').addEventListener('click', function () { sfList(sfParent(sfPath)); });
  $('sftpRefresh').addEventListener('click', function () { sfList(sfPath); });
  $('sftpMkdir').addEventListener('click', function () { var n = prompt('新目录名', ''); if (!n) { return; } var cb = 'sm' + Date.now(); window.__sfCb[cb] = function (errb) { delete window.__sfCb[cb]; var err = b64ToStr(errb); if (err) { alert('创建失败: ' + err); return; } sfList(sfPath); }; bridge.sftpMkdir(sfId, sfJoin(sfPath, n), cb); });
  $('sftpNewFile').addEventListener('click', function () { var n = prompt('新文件名', ''); if (!n) { return; } var cb = 'sn' + Date.now(); window.__sfCb[cb] = function (errb) { delete window.__sfCb[cb]; var err = b64ToStr(errb); if (err) { alert('创建失败: ' + err); return; } sfList(sfPath); }; bridge.sftpTouch(sfId, sfJoin(sfPath, n), cb); });
  $('sftpUpload').addEventListener('click', function () { if (!bridge || !bridge.sftpUpload) { return; } var cb = 'su' + Date.now(); window.__sfCb[cb] = function (errb, datab) { delete window.__sfCb[cb]; var err = b64ToStr(errb); if (err) { alert('上传失败: ' + err); return; } alert('已上传: ' + b64ToStr(datab)); sfList(sfPath); }; bridge.sftpUpload(sfId, sfPath, cb); });

  // ===== grouped host list =====
  function buildHostCard(h, idx) {
    var card = document.createElement('div'); card.className = 'hostcard';
    var av = document.createElement('div'); av.className = 'avatar'; av.textContent = (h.name || h.host || '?').trim().charAt(0).toUpperCase();
    var info = document.createElement('div'); info.className = 'info';
    var nm = document.createElement('div'); nm.className = 'name'; nm.textContent = h.name || (h.user + '@' + h.host);
    var ad = document.createElement('div'); ad.className = 'addr'; ad.textContent = h.user + '@' + h.host + ':' + (h.port || 22) + '  ·  ' + (h.auth === 'key' ? '私钥' : '密码');
    info.appendChild(nm); info.appendChild(ad);
    var ops = document.createElement('div'); ops.className = 'ops';
    var sf = document.createElement('button'); sf.className = 'ico2 sf'; sf.textContent = '📁';
    var ed = document.createElement('button'); ed.className = 'ico2 ed'; ed.textContent = '✏️';
    var del = document.createElement('button'); del.className = 'ico2 del'; del.textContent = '🗑';
    ops.appendChild(sf); ops.appendChild(ed); ops.appendChild(del);
    card.appendChild(av); card.appendChild(info); card.appendChild(ops);
    info.addEventListener('click', function () { openTab('ssh', h); });
    sf.addEventListener('click', function (e) { e.stopPropagation(); openSftp(h); });
    ed.addEventListener('click', function (e) { e.stopPropagation(); openEditor(idx); });
    del.addEventListener('click', function (e) { e.stopPropagation(); if (confirm('删除主机「' + (h.name || h.host) + '」?')) { hosts.splice(idx, 1); saveHosts(); renderHosts(); } });
    return card;
  }
  renderHosts = function () {
    hostListEl.innerHTML = '';
    if (!hosts.length) { var e = document.createElement('div'); e.className = 'empty'; e.textContent = '还没有主机，点右上角「＋ 新建主机」添加你的服务器'; hostListEl.appendChild(e); return; }
    var groups = {}, orderG = [];
    hosts.forEach(function (h, idx) { var g = (h.group || '').trim() || '未分组'; if (!groups[g]) { groups[g] = []; orderG.push(g); } groups[g].push(idx); });
    orderG.sort(function (a, b) { if (a === '未分组') { return 1; } if (b === '未分组') { return -1; } return a.localeCompare(b); });
    orderG.forEach(function (g) {
      var hd = document.createElement('div'); hd.className = 'group-hd';
      hd.textContent = g + '  ·  ' + groups[g].length;
      hostListEl.appendChild(hd);
      groups[g].forEach(function (idx) { hostListEl.appendChild(buildHostCard(hosts[idx], idx)); });
    });
  };

  loadHosts(); loadCommands(); loadGh(); loadFont();
  renderHosts();
  document.addEventListener('visibilitychange', function () { if (!document.hidden) { refit(); } });
  (function () {
    var sp = document.getElementById('splash');
    if (sp) { setTimeout(function () { sp.style.opacity = '0'; setTimeout(function () { if (sp.parentNode) { sp.remove(); } }, 480); }, 600); }
  })();

  var lcPathTimers = {};
  function localPathComplete(id, partial) {
    if (!bridge || !bridge.localComplete) { return; }
    var mt = partial.match(/(\S*)$/);
    var token = mt ? mt[1] : partial;
    var before = partial.slice(0, partial.length - token.length);
    if (!token) { return; }
    if (/^[.\-]+$/.test(token)) { var _s0 = sessions[id]; if (_s0) { _s0.suggest = ''; if (id === activeId) { renderSuggest(); } } return; }
    clearTimeout(lcPathTimers[id]);
    lcPathTimers[id] = setTimeout(function () {
      var cb = 'cp' + Date.now() + Math.random().toString(36).slice(2, 4);
      window.__lcComp[cb] = function (b64) {
        delete window.__lcComp[cb];
        var s = sessions[id]; if (!s || s.line !== partial) { return; }
        var lines = b64ToStr(b64).split('\n').map(function (x) { return x.replace(/\s+$/, ''); }).filter(function (x) { return x; });
        var cand = null;
        for (var i = 0; i < lines.length; i++) { var l = lines[i]; if (l.length > token.length && l.indexOf(token) === 0) { cand = l; break; } }
        if (cand) { s.suggest = before + cand; if (id === activeId) { renderSuggest(); } }
      };
      bridge.localComplete(id, token, (sessions[id] && sessions[id].cwd) || '', cb);
    }, 150);
  }


  // ===== built-in on-screen keyboard (Termius-style, bypasses system IME) =====
  var oskEl = $('osk');
  var oskShift = false, oskCtrl = false;
  (function buildOsk() {
    if (!oskEl) { return; }
    var rows = [
      [['cmd','Cmd',1],['cn','中',1],['esc','Esc',1],['tab','Tab',1],['ctrl','Ctrl',2],['left','←',1],['down','↓',1],['up','↑',1],['right','→',1],['ctrl-c','C-c',1]],
      ['|','/','-','~','_','.',',','$','*','&','<','>'],
      ['1','2','3','4','5','6','7','8','9','0'],
      ['q','w','e','r','t','y','u','i','o','p'],
      ['a','s','d','f','g','h','j','k','l'],
      [['shift','Shf',2],'z','x','c','v','b','n','m',['bs','Del',1],['enter','Ent',1]],
      [['space','Space',0]]
    ];
    rows.forEach(function (row) {
      var r = document.createElement('div'); r.className = 'osk-row';
      row.forEach(function (k) {
        var code, label, sp = 0;
        if (typeof k === 'string') { code = k; label = k; }
        else { code = k[0]; label = k[1]; sp = k[2]; }
        var b = document.createElement('button');
        b.className = 'osk-key' + (sp === 1 ? ' special' : '') + (sp === 2 ? ' special toggle' : '');
        b.setAttribute('data-k', code); b.textContent = label; r.appendChild(b);
      });
      oskEl.appendChild(r);
    });
    oskEl.addEventListener('click', function (e) {
      var b = e.target.closest ? e.target.closest('button') : null; if (!b) { return; }
      oskKey(b.getAttribute('data-k'), b);
    });
  })();
  try { if (termsEl) { termsEl.addEventListener('click', function () { try { document.activeElement.blur(); } catch (e) {} }); } } catch (e) {}
  function oskSend(str) {
    var id = activeId, s = id && sessions[id]; if (!s) { return; }
    trackInput(id, str);
    if (s.localPty) { if (bridge && bridge.localPtyWrite) { bridge.localPtyWrite(id, strToB64(str)); } }
    else if (bridge && bridge.writeSession) { bridge.writeSession(id, strToB64(str)); }
  }
  function oskKey(k, btn) {
    if (!k) { return; }
    if (k === 'cmd') { openPicker(); return; }
    if (k === 'cn') { if (bridge && bridge.inputChinese) { bridge.inputChinese(); } return; }
    if (k === 'shift') { oskShift = !oskShift; if (btn) { btn.classList.toggle('on', oskShift); } return; }
    if (k === 'ctrl') { oskCtrl = !oskCtrl; if (btn) { btn.classList.toggle('on', oskCtrl); } return; }
    if (k === 'tab') {
      var s = activeId && sessions[activeId];
      if (s && s.suggest && s.suggest.indexOf(s.line) === 0 && s.suggest.length > s.line.length) { acceptSuggest(activeId); }
      else { oskSend('\t'); }
      return;
    }
    if (k === 'enter') { oskSend('\r'); return; }
    if (k === 'bs') { oskSend('\x7f'); return; }
    if (k === 'esc') { oskSend('\x1b'); return; }
    if (k === 'left') { oskSend('\x1b[D'); return; }
    if (k === 'right') { oskSend('\x1b[C'); return; }
    if (k === 'up') { oskSend('\x1b[A'); return; }
    if (k === 'down') { oskSend('\x1b[B'); return; }
    if (k === 'ctrl-c') { oskSend('\x03'); return; }
    if (k === 'space') { oskSend(' '); return; }
    var ch = k;
    if (oskCtrl && ch.length === 1) { var cc = ch.toUpperCase().charCodeAt(0); if (cc >= 64 && cc <= 95) { oskSend(String.fromCharCode(cc - 64)); } oskCtrl = false; if (btn) { btn.classList.remove('on'); } return; }
    if (oskShift && ch.length === 1 && ch >= 'a' && ch <= 'z') { ch = ch.toUpperCase(); }
    oskSend(ch);
  }


  window.__inputText = function (b64) {
    var t = b64ToStr(b64); var id = activeId, s = id && sessions[id]; if (!s) { return; }
    trackInput(id, t);
    if (s.localPty) { if (bridge && bridge.localPtyWrite) { bridge.localPtyWrite(id, strToB64(t)); } }
    else if (bridge && bridge.writeSession) { bridge.writeSession(id, strToB64(t)); }
  };


  var oskHidden = false;
  try {
    $('oskToggle').addEventListener('click', function () {
      oskHidden = !oskHidden;
      var o = $('osk');
      if (oskHidden) { o.classList.add('hidden'); } else { o.classList.remove('hidden'); }
    });
  } catch (e) {}


  setTimeout(loadSysCommands, 700);

  try { var _ps = $('pickSearch'); if (_ps) { _ps.addEventListener('input', function () { renderPicker(this.value); }); } } catch (e) {}
  try { var _cs = $('cmdSearch'); if (_cs) { _cs.addEventListener('input', function () { renderCmds(); }); } } catch (e) {}

  var cmdDlgIndex = -1;
  function toast(msg) { try { if (bridge && bridge.toast) { bridge.toast(msg); } } catch (e) {} }
  function openCmdEditor(i) {
    cmdDlgIndex = (typeof i === 'number') ? i : -1;
    var c = cmdDlgIndex >= 0 ? commands[cmdDlgIndex] : { name: '', command: '' };
    $('cmdDlgTitle').textContent = cmdDlgIndex >= 0 ? '\u7f16\u8f91\u547d\u4ee4' : '\u65b0\u589e\u547d\u4ee4';
    $('cmdDlgName').value = c.name || '';
    $('cmdDlgText').value = c.command || '';
    $('cmdDlg').classList.remove('hidden');
    setTimeout(function () { try { $('cmdDlgName').focus(); } catch (e) {} }, 50);
  }
  function closeCmdDlg() { $('cmdDlg').classList.add('hidden'); }
  function saveCmdDlg() {
    var name = $('cmdDlgName').value.trim();
    var text = $('cmdDlgText').value;
    if (!text.trim()) { toast('\u547d\u4ee4\u5185\u5bb9\u4e0d\u80fd\u4e3a\u7a7a'); return; }
    if (cmdDlgIndex >= 0) { var c = commands[cmdDlgIndex]; commands[cmdDlgIndex] = { name: name || text.slice(0, 24), command: text, appendCR: c.appendCR !== false, hidden: !!c.hidden, group: c.group || '' }; }
    else { commands.push({ name: name || text.slice(0, 24), command: text, appendCR: true, hidden: false }); }
    saveCommands(); renderCmds(); closeCmdDlg();
  }
  var _confirmCb = null;
  function confirmDialog(msg, cb) { $('confirmMsg').textContent = msg; _confirmCb = cb; $('confirmBox').classList.remove('hidden'); }
  (function wireCmdDlg() {
    try {
      $('cmdDlgCancel').addEventListener('click', closeCmdDlg);
      $('cmdDlgSave').addEventListener('click', saveCmdDlg);
      $('cmdDlg').addEventListener('click', function (e) { if (e.target === $('cmdDlg')) { closeCmdDlg(); } });
      $('confirmNo').addEventListener('click', function () { $('confirmBox').classList.add('hidden'); _confirmCb = null; });
      $('confirmYes').addEventListener('click', function () { $('confirmBox').classList.add('hidden'); var cb = _confirmCb; _confirmCb = null; if (cb) { cb(); } });
    } catch (e) {}
  })();


})();
