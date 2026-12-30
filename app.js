/* AI 비서실 대시보드
 * - Google 로그인 게이트: ID 토큰을 릴레이에 보내 24시간 세션 토큰을 받습니다.
 * - 세션 토큰은 sessionStorage 에만 둡니다(브라우저를 닫으면 사라짐).
 * - 프론트엔드에는 비밀값이 없습니다. config.js 의 클라이언트 ID·릴레이 주소뿐입니다.
 */
(function () {
  'use strict';

  var CFG = window.AI_OFFICE_CONFIG || {};
  var RELAY = String(CFG.RELAY_URL || '').trim().replace(/\/+$/, '');
  var CLIENT_ID = String(CFG.GOOGLE_CLIENT_ID || '').trim();

  var KEY_SESSION = 'ai-office.session';
  var KEY_EMAIL = 'ai-office.email';
  var KEY_MODE = 'ai-office.mode';
  var KEY_TURNS = 'ai-office.turns';
  var KEY_TARGET = 'ai-office.target';
  var KEY_TAB = 'ai-office.tab';
  var KEY_DEBATE_PEOPLE = 'ai-office.debate.people';
  var KEY_DEBATE_ROUNDS = 'ai-office.debate.rounds';
  var KEY_DEBATE_CURRENT = 'ai-office.debate.current';

  var DESK_POLL_MS = 25000; // 25초
  var ROOM_SYNC_MS = 28000; // 28초
  var DEBATE_JOIN_POLL_MS = 20000; // 20초 — 뮤즈·피클 합류 확인
  var TURN_CHOICES = [4, 6, 8];
  var DEBATE_ORDER = ['gemini', 'groq', 'muse', 'pickle'];
  var DEBATE_ROUND_CHOICES = [1, 2, 3];
  var DEBATE_META = {
    gemini: { label: 'Gemini', role: '전략·리서치', avatar: 'G' },
    groq: { label: 'Groq', role: '반박·교정', avatar: 'Q' },
    muse: { label: '메타 뮤즈', role: '기획·초안', avatar: '뮤' },
    pickle: { label: '피클', role: '사단장 · 지휘·배정·최종 검수·결론 보고', avatar: '피' }
  };

  var state = {
    session: '',
    email: '',
    mode: 'single',
    turns: 4,
    target: 'pickle',
    desk: [],
    feed: [],
    acked: {},
    tidy: false,
    busy: false,
    deskTimer: null,
    roomTimer: null,
    feedSignature: '',
    deskSignature: '',
    gisReady: false,
    bound: false,
    debate: {
      status: null,
      people: { gemini: true, groq: true, muse: false, pickle: false },
      rounds: 2,
      running: false,
      currentId: '',
      detail: null,
      list: [],
      historySignature: '',
      joinTimer: null
    }
  };

  // ---------- 작은 도구들 -------------------------------------------
  function $(id) {
    return document.getElementById(id);
  }

  function el(tag, className) {
    var node = document.createElement(tag);
    if (className) node.className = className;
    return node;
  }

  function read(key) {
    try {
      return window.sessionStorage.getItem(key) || '';
    } catch (err) {
      return '';
    }
  }

  function write(key, value) {
    try {
      window.sessionStorage.setItem(key, value);
    } catch (err) {
      /* 저장이 막힌 브라우저에서는 이번 화면에서만 유지합니다. */
    }
  }

  function remove(key) {
    try {
      window.sessionStorage.removeItem(key);
    } catch (err) {}
  }

  function timeLabel(iso) {
    if (!iso) return '';
    var date = new Date(iso);
    if (isNaN(date.getTime())) return '';
    return date.toLocaleTimeString('ko-KR', { hour: '2-digit', minute: '2-digit' });
  }

  function clockNow() {
    return new Date().toLocaleTimeString('ko-KR', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
  }

  function setText(id, text) {
    var node = $(id);
    if (node) node.textContent = text;
  }

  function labelFor(source) {
    if (source === 'pickle') return '피클AI';
    if (source === 'muse' || source === 'agent-room') return '메타 뮤즈';
    if (source === 'web') return '나';
    return 'AI';
  }

  function letterFor(source) {
    if (source === 'pickle') return '피';
    if (source === 'muse' || source === 'agent-room') return '뮤';
    return '나';
  }

  function avatarClass(source) {
    return source === 'pickle' ? 'avatar avatar-pickle' : 'avatar avatar-muse';
  }

  function api(path, options) {
    var opts = options || {};
    var headers = { 'Content-Type': 'application/json' };
    if (state.session) headers.Authorization = 'Bearer ' + state.session;
    return fetch(RELAY + path, {
      method: opts.method || 'GET',
      headers: headers,
      body: opts.body ? JSON.stringify(opts.body) : undefined
    }).then(function (response) {
      if (response.status === 401) {
        signOut('세션이 만료되었습니다. 다시 로그인해 주세요.');
        var expired = new Error('세션이 만료되었습니다.');
        expired.sessionExpired = true;
        throw expired;
      }
      return response
        .json()
        .catch(function () {
          return {};
        })
        .then(function (data) {
          if (!response.ok) {
            var message = (data && data.error && data.error.message) || '요청에 실패했습니다. (' + response.status + ')';
            var error = new Error(message);
            error.status = response.status;
            throw error;
          }
          return data;
        });
    });
  }

  // ---------- 로그인 -------------------------------------------------
  function loadGis() {
    return new Promise(function (resolve, reject) {
      if (window.google && window.google.accounts && window.google.accounts.id) return resolve();
      var script = document.createElement('script');
      script.src = 'https://accounts.google.com/gsi/client';
      script.async = true;
      script.defer = true;
      script.onload = function () {
        resolve();
      };
      script.onerror = function () {
        reject(new Error('Google 로그인 스크립트를 불러오지 못했습니다.'));
      };
      document.head.appendChild(script);
    });
  }

  function renderGoogleButton() {
    var holder = $('gsi-button');
    if (!holder) return;
    holder.innerHTML = '';
    if (!RELAY) {
      setGate('config.js 의 RELAY_URL 이 비어 있습니다. Render 릴레이 주소를 넣어 주세요.', true);
      return;
    }
    if (!CLIENT_ID) {
      setGate('config.js 의 GOOGLE_CLIENT_ID 를 채우면 Google 로그인 버튼이 나타납니다.', true);
      return;
    }
    if (!window.isSecureContext && location.hostname !== 'localhost' && location.hostname !== '127.0.0.1') {
      setGate('Google 로그인은 https 주소에서만 동작합니다.', true);
      return;
    }
    loadGis()
      .then(function () {
        window.google.accounts.id.initialize({
          client_id: CLIENT_ID,
          callback: onCredential,
          auto_select: false,
          cancel_on_tap_outside: true
        });
        window.google.accounts.id.renderButton(holder, {
          theme: 'outline',
          size: 'large',
          type: 'standard',
          text: 'signin_with',
          shape: 'pill',
          locale: 'ko'
        });
        state.gisReady = true;
      })
      .catch(function (err) {
        setGate(err.message, true);
      });
  }

  function onCredential(response) {
    if (!response || !response.credential) return;
    setGate('확인 중…', true);
    fetch(RELAY + '/api/auth/google', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id_token: response.credential })
    })
      .then(function (res) {
        return res
          .json()
          .catch(function () {
            return {};
          })
          .then(function (data) {
            if (!res.ok) {
              throw new Error((data && data.error && data.error.message) || '로그인에 실패했습니다.');
            }
            return data;
          });
      })
      .then(function (data) {
        state.session = data.session_token;
        state.email = data.email || '';
        write(KEY_SESSION, state.session);
        write(KEY_EMAIL, state.email);
        enterApp();
      })
      .catch(function (err) {
        setGate(err.message || '로그인에 실패했습니다.');
      });
  }

  function setGate(message, isInfo) {
    var node = $('gate-message');
    if (!node) return;
    node.textContent = message || '';
    node.className = 'gate-message' + (isInfo && message ? ' is-info' : '');
  }

  function showGate(message, isInfo) {
    $('app').hidden = true;
    $('gate').hidden = false;
    setGate(message, isInfo);
    renderGoogleButton();
  }

  function clearSession() {
    state.session = '';
    state.email = '';
    remove(KEY_SESSION);
    remove(KEY_EMAIL);
  }

  function signOut(message) {
    clearSession();
    stopTimers();
    state.desk = [];
    state.feed = [];
    state.feedSignature = '';
    state.deskSignature = '';
    state.debate.status = null;
    state.debate.detail = null;
    state.debate.currentId = '';
    state.debate.list = [];
    state.debate.historySignature = '';
    remove(KEY_DEBATE_CURRENT);
    showGate(message || '로그아웃했습니다. 다시 로그인해 주세요.', true);
  }

  function stopTimers() {
    if (state.deskTimer) {
      clearTimeout(state.deskTimer);
      state.deskTimer = null;
    }
    if (state.roomTimer) {
      clearInterval(state.roomTimer);
      state.roomTimer = null;
    }
    if (state.debate.joinTimer) {
      clearTimeout(state.debate.joinTimer);
      state.debate.joinTimer = null;
    }
  }

  function enterApp() {
    $('gate').hidden = true;
    $('app').hidden = false;
    setText('who', state.email || '');
    if (!state.bound) {
      // 로그아웃 뒤 다시 로그인해도 이벤트가 두 번 걸리지 않게 한 번만 묶습니다.
      setupTabs();
      setupDesk();
      setupComposer();
      setupDebate();
      state.bound = true;
    }
    loadComposerState();
    loadDebateState();
    var savedTab = read(KEY_TAB);
    switchTab(savedTab === 'room' || savedTab === 'debate' ? savedTab : 'desk', true);
    syncFeed(false);
    if (state.roomTimer) clearInterval(state.roomTimer);
    state.roomTimer = setInterval(function () {
      if (!document.hidden) syncFeed(false);
    }, ROOM_SYNC_MS);
    if (hasWaitingDesk()) scheduleDeskPoll(1500);
  }

  // ---------- 탭 -----------------------------------------------------
  function setupTabs() {
    Array.prototype.forEach.call(document.querySelectorAll('.tabs .tab'), function (tab) {
      tab.addEventListener('click', function () {
        switchTab(tab.dataset.panel);
      });
    });
  }

  function currentPanel() {
    if ($('panel-room') && !$('panel-room').hidden) return 'room';
    if ($('panel-debate') && !$('panel-debate').hidden) return 'debate';
    return 'desk';
  }

  function switchTab(name, silent) {
    if (name !== 'room' && name !== 'debate') name = 'desk';
    $('panel-desk').hidden = name !== 'desk';
    $('panel-room').hidden = name !== 'room';
    $('panel-debate').hidden = name !== 'debate';
    [['desk', 'tab-desk'], ['room', 'tab-room'], ['debate', 'tab-debate']].forEach(function (pair) {
      var on = pair[0] === name;
      var tab = $(pair[1]);
      if (!tab) return;
      tab.classList.toggle('is-active', on);
      tab.setAttribute('aria-selected', String(on));
    });
    if (!silent) write(KEY_TAB, name);
    if (name === 'room') {
      renderFeed();
      var feed = $('feed');
      if (feed) feed.scrollTop = feed.scrollHeight;
    } else if (name === 'desk') {
      renderDesk();
    } else {
      enterDebateTab();
    }
    ackVisible();
  }

  // ---------- 비서실 지시 (1회 질문 + 25초 폴링) ---------------------
  function setupDesk() {
    var chips = document.querySelectorAll('#panel-desk .chip');
    Array.prototype.forEach.call(chips, function (chip) {
      chip.addEventListener('click', function () {
        state.target = chip.dataset.target === 'muse' ? 'muse' : 'pickle';
        write(KEY_TARGET, state.target);
        Array.prototype.forEach.call(chips, function (other) {
          other.classList.toggle('is-active', other === chip);
        });
      });
    });
    $('desk-send').addEventListener('click', sendDesk);
    $('desk-input').addEventListener('keydown', function (event) {
      if ((event.metaKey || event.ctrlKey) && event.key === 'Enter') sendDesk();
    });
    syncDeskTargetChips();
    renderDesk();
  }

  function syncDeskTargetChips() {
    var chips = document.querySelectorAll('#panel-desk .chip');
    Array.prototype.forEach.call(chips, function (chip) {
      chip.classList.toggle('is-active', chip.dataset.target === state.target);
    });
  }

  function hasWaitingDesk() {
    return state.desk.some(function (item) {
      return item.status !== 'done';
    });
  }

  function sendDesk() {
    var input = $('desk-input');
    var text = input.value.trim();
    if (!text) {
      input.focus();
      return;
    }
    var button = $('desk-send');
    button.disabled = true;
    setText('desk-poll', '보내는 중…');
    api('/api/muse-chat/send', {
      method: 'POST',
      body: { message: text, meeting_turns: 1, target: state.target }
    })
      .then(function (data) {
        input.value = '';
        if (data && data.item) {
          state.desk.unshift(data.item);
          state.deskSignature = '';
          renderDesk();
        }
        setText('desk-poll', '25초 확인 · 마지막 ' + clockNow());
        scheduleDeskPoll(DESK_POLL_MS);
      })
      .catch(function (err) {
        setText('desk-poll', err.message, false);
      })
      .then(function () {
        button.disabled = false;
      });
  }

  function scheduleDeskPoll(delay) {
    if (state.deskTimer) clearTimeout(state.deskTimer);
    state.deskTimer = setTimeout(function () {
      state.deskTimer = null;
      pollDesk().then(function () {
        if (hasWaitingDesk()) scheduleDeskPoll(DESK_POLL_MS);
      });
    }, delay || DESK_POLL_MS);
  }

  function pollDesk() {
    if (!state.session || !hasWaitingDesk()) return Promise.resolve();
    return api('/api/agent-chat/feed?limit=100')
      .then(function (data) {
        var items = (data && data.items) || [];
        var byId = {};
        items.forEach(function (item) {
          byId[item.id] = item;
        });
        state.desk = state.desk.map(function (item) {
          return byId[item.id] || item;
        });
        state.deskSignature = '';
        renderDesk();
        if (currentPanel() === 'desk') {
          setText('desk-poll', '25초 확인 · 마지막 ' + clockNow());
        }
        mergeIntoFeed(items);
        ackVisible();
      })
      .catch(function (err) {
        if (!err.sessionExpired) setText('desk-poll', '확인 실패: ' + err.message);
      });
  }

  function topicOf(item) {
    var parsed = parseItem(item);
    return parsed.topic || item.message || '';
  }

  function renderDesk() {
    var list = $('desk-list');
    if (!list) return;
    var signature = JSON.stringify(state.desk.map(function (item) {
      return [item.id, item.status, item.reply, item.acked, item.created_at];
    }));
    if (signature === state.deskSignature) {
      ackVisible();
      return;
    }
    state.deskSignature = signature;

    if (!state.desk.length) {
      list.innerHTML = '<p class="empty-note">아직 보낸 지시가 없습니다. 무엇이든 물어보세요.</p>';
      return;
    }
    list.innerHTML = '';
    state.desk
      .slice()
      .sort(function (a, b) {
        return String(b.created_at || '').localeCompare(String(a.created_at || ''));
      })
      .forEach(function (item) {
        list.appendChild(deskCard(item));
      });
    ackVisible();
  }

  function deskCard(item) {
    var card = el('div', 'desk-card');
    var done = item.status === 'done';

    var head = el('div', 'desk-head');
    var to = el('span', 'desk-to');
    var avatar = el('span', avatarClass(item.source));
    avatar.textContent = letterFor(item.source);
    to.appendChild(avatar);
    to.appendChild(document.createTextNode(labelFor(item.source)));
    head.appendChild(to);

    var meta = el('span');
    var dot = el('span', 'status-dot ' + (done ? 'is-done' : 'is-pending'));
    meta.appendChild(dot);
    meta.appendChild(document.createTextNode((done ? '답변 완료' : '답변 대기') + ' · ' + timeLabel(item.created_at)));
    head.appendChild(meta);
    card.appendChild(head);

    var question = el('div', 'desk-q');
    question.textContent = topicOf(item);
    card.appendChild(question);

    var answer = el('div', 'desk-a' + (done ? '' : ' is-waiting'));
    answer.textContent = done ? item.reply || '(빈 답변)' : '아직 답변이 없습니다. 25초마다 확인합니다.';
    card.appendChild(answer);
    return card;
  }

  // ---------- 에이전트 채팅방 (28초 동기화) -------------------------
  function parseItem(item) {
    var text = item.message || '';
    var match = /^\[자동 회의 (\d+)\/(\d+)\]\s*주제:\s*([^\n]*)/.exec(text);
    if (!match) {
      return {
        isMeeting: Number(item.max_turns || 1) > 1,
        turn: Number(item.turn_index || 1),
        max: Number(item.max_turns || 1),
        topic: String(item.topic || text).trim()
      };
    }
    return {
      isMeeting: true,
      turn: Number(match[1]) || Number(item.turn_index || 1),
      max: Number(match[2]) || Number(item.max_turns || 1),
      topic: String(item.topic || match[3] || '').trim()
    };
  }

  function mergeIntoFeed(items) {
    if (!items || !items.length) return;
    var byId = {};
    state.feed.forEach(function (item) {
      byId[item.id] = item;
    });
    items.forEach(function (item) {
      byId[item.id] = item;
    });
    var merged = Object.keys(byId).map(function (id) {
      return byId[id];
    });
    merged.sort(function (a, b) {
      return String(a.created_at || '').localeCompare(String(b.created_at || ''));
    });
    state.feed = merged;
    renderFeed();
  }

  function groupByMeeting(items) {
    var groups = [];
    var index = {};
    items.forEach(function (item) {
      var key = item.meeting_id || item.id;
      if (!index[key]) {
        index[key] = { id: key, items: [], topic: item.topic || '' };
        groups.push(index[key]);
      }
      index[key].items.push(item);
      if (item.topic) index[key].topic = item.topic;
    });
    return groups;
  }

  function syncFeed(showError) {
    if (!state.session) return Promise.resolve();
    return api('/api/agent-chat/feed?limit=200')
      .then(function (data) {
        var items = (data && data.items) || [];
        state.feed = items;
        // 1회 질문은 새로고침해도 지시 탭에 남습니다.
        var merged = {};
        state.desk.forEach(function (item) {
          merged[item.id] = item;
        });
        items.forEach(function (item) {
          if (Number(item.max_turns || 1) === 1) merged[item.id] = item;
        });
        state.desk = Object.keys(merged).map(function (id) {
          return merged[id];
        });
        state.deskSignature = '';
        renderFeed();
        renderDesk();
        if (hasWaitingDesk() && !state.deskTimer) scheduleDeskPoll(2500);
        setText('room-sync', '마지막 동기화 ' + clockNow() + ' · 28초마다');
        if (showError) setComposerMessage('동기화했습니다.', true);
      })
      .catch(function (err) {
        if (err.sessionExpired) return;
        setText('room-sync', '동기화 실패 · ' + err.message);
      });
  }

  function renderFeed() {
    var feed = $('feed');
    if (!feed) return;
    var signature = JSON.stringify(state.feed.map(function (item) {
      return [item.id, item.status, item.reply, item.acked, state.tidy];
    }));
    if (signature === state.feedSignature) {
      ackVisible();
      return;
    }
    state.feedSignature = signature;

    if (!state.feed.length) {
      feed.innerHTML =
        '<p class="feed-empty">아직 대화가 없습니다.<br />아래에서 🤝 자동 회의를 켜고 주제를 적으면<br />피클AI와 메타 뮤즈가 4~8턴 이야기합니다.</p>';
      return;
    }

    var nearBottom = feed.scrollHeight - feed.scrollTop - feed.clientHeight < 90;
    var groups = groupByMeeting(state.feed);
    feed.innerHTML = '';

    if (state.tidy && groups.length > 1) {
      var hiddenGroups = groups.slice(0, -1);
      var hiddenCount = hiddenGroups.reduce(function (sum, group) {
        return sum + group.items.length;
      }, 0);
      var note = el('div', 'collapsed-note');
      note.textContent = '이전 대화 ' + hiddenGroups.length + '건 · ' + hiddenCount + '개 메시지 접힘';
      feed.appendChild(note);
      groups = groups.slice(-1);
    }

    groups.forEach(function (group) {
      feed.appendChild(renderGroup(group));
    });

    if (nearBottom) feed.scrollTop = feed.scrollHeight;
    ackVisible();
  }

  function renderGroup(group) {
    var wrap = el('div', 'group');
    group.items.forEach(function (item) {
      var parsed = parseItem(item);
      if (parsed.isMeeting && parsed.turn > 1) {
        // 2턴 이후 중계문: 노란 말풍선 대신 가운데 한 줄 배지
        var badge = el('div', 'relay-badge');
        badge.textContent =
          '🤝 회의 ' + parsed.turn + '/' + parsed.max + ' · ' + labelFor(item.source) + '에게 전달 중';
        wrap.appendChild(badge);
      } else {
        // 1턴(또는 1회 질문): 머리말을 떼고 주제 원문만
        var mine = el('div', 'msg-me');
        var mineBubble = el('div', 'bubble');
        mineBubble.textContent = parsed.topic || item.message || '';
        mine.appendChild(mineBubble);
        wrap.appendChild(mine);
      }

      if (item.status === 'done' && item.reply) {
        wrap.appendChild(agentBubble(item));
      } else {
        wrap.appendChild(agentPendingBubble(item));
      }
    });
    return wrap;
  }

  function agentBubble(item) {
    var row = el('div', 'msg-agent' + (item.source === 'pickle' ? ' is-pickle' : ' is-muse'));
    var avatar = el('span', avatarClass(item.source));
    avatar.textContent = letterFor(item.source);
    row.appendChild(avatar);

    var body = el('div', 'msg-body');
    var name = el('div', 'msg-name');
    name.textContent = labelFor(item.source);
    var bubble = el('div', 'bubble');
    bubble.textContent = item.reply;
    body.appendChild(name);
    body.appendChild(bubble);
    row.appendChild(body);
    return row;
  }

  function agentPendingBubble(item) {
    var row = el('div', 'msg-agent' + (item.source === 'pickle' ? ' is-pickle' : ' is-muse'));
    var avatar = el('span', avatarClass(item.source));
    avatar.textContent = letterFor(item.source);
    row.appendChild(avatar);

    var body = el('div', 'msg-body');
    var name = el('div', 'msg-name');
    name.textContent = labelFor(item.source);
    var bubble = el('div', 'bubble is-pending');
    bubble.textContent = '…답변 대기 중';
    body.appendChild(name);
    body.appendChild(bubble);
    row.appendChild(body);
    return row;
  }

  // 화면에 띄운 완료 항목은 즉시 ack (지시 탭·채팅방 공통)
  function ackVisible() {
    if (!state.session) return;
    var panel = currentPanel();
    if (panel === 'debate') return;
    var items = panel === 'room' ? state.feed : state.desk;
    var ids = [];
    items.forEach(function (item) {
      if (item.status === 'done' && !item.acked && !state.acked[item.id]) {
        state.acked[item.id] = true;
        ids.push(item.id);
      }
    });
    if (!ids.length) return;
    api('/api/muse-chat/ack', { method: 'POST', body: { ids: ids } }).catch(function () {});
  }

  // ---------- 다자 토론방 --------------------------------------------
  function setupDebate() {
    Array.prototype.forEach.call(document.querySelectorAll('#panel-debate .chip[data-debater]'), function (chip) {
      chip.addEventListener('click', function () {
        var id = chip.dataset.debater;
        if (!DEBATE_META[id]) return;
        if (!state.debate.people[id] && !debateConnected(id)) {
          setDebateMessage(DEBATE_META[id].label + '가 서버에 연결되지 않았습니다. (키 미설정)', false);
          return;
        }
        state.debate.people[id] = !state.debate.people[id];
        syncDebateChips();
        saveDebatePrefs();
      });
    });
    Array.prototype.forEach.call(document.querySelectorAll('#debate-rounds .pill'), function (pill) {
      pill.addEventListener('click', function () {
        var rounds = parseInt(pill.dataset.rounds, 10);
        if (DEBATE_ROUND_CHOICES.indexOf(rounds) === -1) return;
        state.debate.rounds = rounds;
        saveDebatePrefs();
        syncDebateRounds();
      });
    });
    $('debate-start').addEventListener('click', startDebate);
    $('debate-topic').addEventListener('keydown', function (event) {
      if ((event.metaKey || event.ctrlKey) && event.key === 'Enter') startDebate();
    });
    $('debate-result').addEventListener('click', function (event) {
      var target = event.target;
      if (target && target.dataset && target.dataset.action === 'delete-debate') {
        deleteDebate(target.dataset.id);
      }
    });
    $('debate-history').addEventListener('click', function (event) {
      var node = event.target;
      while (node && node !== this && !(node.dataset && node.dataset.id)) node = node.parentNode;
      if (node && node !== this && node.dataset && node.dataset.id) openDebate(node.dataset.id);
    });
    syncDebateChips();
    syncDebateRounds();
  }

  function saveDebatePrefs() {
    try {
      write(KEY_DEBATE_PEOPLE, JSON.stringify(state.debate.people));
      write(KEY_DEBATE_ROUNDS, String(state.debate.rounds));
    } catch (err) {}
  }

  function loadDebateState() {
    try {
      var saved = JSON.parse(read(KEY_DEBATE_PEOPLE) || 'null');
      if (saved && typeof saved === 'object') {
        DEBATE_ORDER.forEach(function (id) {
          state.debate.people[id] = !!saved[id];
        });
      }
    } catch (err) {}
    var rounds = parseInt(read(KEY_DEBATE_ROUNDS), 10);
    if (DEBATE_ROUND_CHOICES.indexOf(rounds) !== -1) state.debate.rounds = rounds;
    state.debate.currentId = read(KEY_DEBATE_CURRENT) || '';
    state.debate.historySignature = '';
    syncDebateChips();
    syncDebateRounds();
  }

  function debateConnected(id) {
    var list = (state.debate.status && state.debate.status.participants) || [];
    for (var i = 0; i < list.length; i++) {
      if (list[i].id === id) return !!list[i].connected;
    }
    return true;
  }

  function syncDebateChips() {
    Array.prototype.forEach.call(document.querySelectorAll('#panel-debate .chip[data-debater]'), function (chip) {
      var id = chip.dataset.debater;
      var connected = debateConnected(id);
      var on = !!state.debate.people[id] && connected;
      chip.classList.toggle('is-active', on);
      chip.classList.toggle('is-unavailable', !connected);
      chip.setAttribute('aria-pressed', String(on));
      chip.title = connected ? '' : DEBATE_META[id].label + '가 서버에 연결되지 않았습니다.';
    });
  }

  function syncDebateRounds() {
    Array.prototype.forEach.call(document.querySelectorAll('#debate-rounds .pill'), function (pill) {
      pill.classList.toggle('is-active', parseInt(pill.dataset.rounds, 10) === state.debate.rounds);
    });
  }

  function setDebateMessage(message, isInfo) {
    var node = $('debate-message');
    if (!node) return;
    node.textContent = message || '';
    node.className = 'muted debate-message' + (isInfo ? '' : ' is-error');
  }

  function debateStatusLabel(status) {
    if (status === 'completed') return '토론 완료';
    if (status === 'partial') return '일부만 완료';
    if (status === 'failed') return '실패';
    if (status === 'queued') return '릴레이 합류 대기';
    if (status === 'running') return '진행 중';
    return status || '';
  }

  function enterDebateTab() {
    if (!state.session) return;
    refreshDebateStatus();
    loadDebateList().then(function () {
      if (state.debate.currentId && (!state.debate.detail || state.debate.detail.id !== state.debate.currentId)) {
        openDebate(state.debate.currentId, true);
      } else if (state.debate.detail) {
        renderDebate(state.debate.detail);
        scheduleDebateJoinPoll();
      } else {
        renderDebate(null);
      }
    });
  }

  function refreshDebateStatus() {
    if (!state.session) return Promise.resolve();
    return api('/api/debate/status')
      .then(function (data) {
        state.debate.status = data;
        renderDebateBadges((data && data.participants) || []);
        syncDebateChips();
      })
      .catch(function (err) {
        if (err.sessionExpired) return;
        var wrap = $('debate-badges');
        if (!wrap) return;
        wrap.innerHTML = '';
        var note = el('span', 'muted');
        note.textContent = '연결 상태를 확인하지 못했습니다: ' + err.message;
        wrap.appendChild(note);
      });
  }

  function renderDebateBadges(participants) {
    var wrap = $('debate-badges');
    if (!wrap) return;
    wrap.innerHTML = '';
    if (!participants.length) {
      var empty = el('span', 'muted');
      empty.textContent = '연결 정보가 없습니다.';
      wrap.appendChild(empty);
      return;
    }
    participants.forEach(function (p) {
      var badge = el('span', 'debate-badge ' + (p.connected ? 'is-on' : 'is-off'));
      badge.title = p.label + ' · ' + (p.role || '');
      badge.appendChild(el('span', 'status-dot ' + (p.connected ? 'is-done' : 'is-off')));
      var name = el('strong');
      name.textContent = p.label;
      badge.appendChild(name);
      var sub = el('span', 'debate-badge-sub');
      if (p.kind === 'instant') {
        sub.textContent = p.connected ? (p.model || '연결됨') : '키 미설정';
      } else {
        sub.textContent = '릴레이' + (p.pending ? ' · 대기 ' + p.pending : '');
      }
      badge.appendChild(sub);
      wrap.appendChild(badge);
    });
  }

  function startDebate() {
    if (state.debate.running) return;
    var input = $('debate-topic');
    var topic = input.value.trim();
    if (!topic) {
      setDebateMessage('토론 주제를 적어 주세요.', false);
      input.focus();
      return;
    }
    var people = DEBATE_ORDER.filter(function (id) {
      return state.debate.people[id] && debateConnected(id);
    });
    if (!people.length) {
      setDebateMessage('참여할 AI 를 하나 이상 골라 주세요.', false);
      return;
    }
    state.debate.running = true;
    $('debate-start').disabled = true;
    setDebateMessage('토론 중… Gemini·Groq 가 발언을 만들고 있습니다. 보통 15~40초 걸립니다.', true);
    api('/api/debate/run', {
      method: 'POST',
      body: { topic: topic, participants: people, rounds: state.debate.rounds }
    })
      .then(function (data) {
        var debate = data && data.debate;
        if (debate) {
          input.value = '';
          state.debate.currentId = debate.id;
          state.debate.detail = debate;
          write(KEY_DEBATE_CURRENT, debate.id);
          renderDebate(debate);
          scheduleDebateJoinPoll();
          setDebateMessage(debateStatusLabel(debate.status) + ' · ' + (debate.errors && debate.errors.length ? debate.errors.length + '건 실패 포함' : '모든 발언 완료'), true);
          loadDebateList();
          refreshDebateStatus();
        }
      })
      .catch(function (err) {
        if (err.sessionExpired) return;
        setDebateMessage(err.message, false);
        // 실패한 토론도 서버에 저장되므로 목록을 다시 불러옵니다.
        loadDebateList();
      })
      .then(function () {
        state.debate.running = false;
        $('debate-start').disabled = false;
      });
  }

  function loadDebateList() {
    if (!state.session) return Promise.resolve();
    return api('/api/debate/list?limit=20')
      .then(function (data) {
        state.debate.list = (data && data.debates) || [];
        renderDebateHistory();
      })
      .catch(function () {});
  }

  function openDebate(id, silent) {
    if (!id || !state.session) return Promise.resolve();
    return api('/api/debate/' + encodeURIComponent(id))
      .then(function (data) {
        var debate = data && data.debate;
        if (!debate) return;
        state.debate.currentId = debate.id;
        state.debate.detail = debate;
        write(KEY_DEBATE_CURRENT, debate.id);
        renderDebate(debate);
        renderDebateHistory();
        scheduleDebateJoinPoll();
      })
      .catch(function (err) {
        if (err.sessionExpired) return;
        if (err.status === 404) {
          state.debate.currentId = '';
          state.debate.detail = null;
          remove(KEY_DEBATE_CURRENT);
          renderDebate(null);
          renderDebateHistory();
          return;
        }
        if (!silent) setDebateMessage('토론을 불러오지 못했습니다: ' + err.message, false);
      });
  }

  function deleteDebate(id) {
    if (!id) return;
    if (!window.confirm('이 토론 기록을 삭제할까요?')) return;
    api('/api/debate/' + encodeURIComponent(id), { method: 'DELETE' })
      .then(function () {
        if (state.debate.currentId === id) {
          state.debate.currentId = '';
          state.debate.detail = null;
          remove(KEY_DEBATE_CURRENT);
          renderDebate(null);
        }
        setDebateMessage('토론을 삭제했습니다.', true);
        loadDebateList();
      })
      .catch(function (err) {
        if (!err.sessionExpired) setDebateMessage('삭제하지 못했습니다: ' + err.message, false);
      });
  }

  function scheduleDebateJoinPoll() {
    if (state.debate.joinTimer) {
      clearTimeout(state.debate.joinTimer);
      state.debate.joinTimer = null;
    }
    var detail = state.debate.detail;
    if (!detail || !detail.relay_requests || !detail.relay_requests.length) return;
    if ((detail.joined || []).length >= detail.relay_requests.length) return;
    state.debate.joinTimer = setTimeout(function () {
      state.debate.joinTimer = null;
      if (!state.session || document.hidden) return;
      if (currentPanel() !== 'debate') return; // 다른 탭에 있으면 들어올 때 갱신
      openDebate(state.debate.currentId, true);
    }, DEBATE_JOIN_POLL_MS);
  }

  function renderDebateHistory() {
    var host = $('debate-history');
    var wrap = $('debate-history-wrap');
    if (!host || !wrap) return;
    var list = state.debate.list || [];
    var signature = JSON.stringify(list.map(function (d) {
      return [d.id, d.status, d.turn_count, d.joined, state.debate.currentId === d.id];
    }));
    if (signature === state.debate.historySignature) return;
    state.debate.historySignature = signature;
    host.innerHTML = '';
    wrap.hidden = !list.length;
    list.forEach(function (d) {
      var item = el('button', 'debate-history-item' + (d.id === state.debate.currentId ? ' is-active' : ''));
      item.type = 'button';
      item.dataset.id = d.id;
      var top = el('span', 'debate-history-top');
      var st = el('span', 'debate-history-status is-' + (d.status || 'running'));
      st.textContent = debateStatusLabel(d.status);
      top.appendChild(st);
      var when = el('span', 'muted');
      when.textContent = timeLabel(d.created_at) + ' · ' + (d.turn_count || 0) + '개 발언';
      top.appendChild(when);
      item.appendChild(top);
      var topic = el('span', 'debate-history-topic');
      topic.textContent = d.topic || '';
      item.appendChild(topic);
      var preview = el('span', 'debate-history-preview');
      preview.textContent = d.summary_preview || '아직 발언이 없습니다.';
      item.appendChild(preview);
      host.appendChild(item);
    });
  }

  function debateBubble(turn) {
    var speaker = turn.speaker || 'gemini';
    var meta = DEBATE_META[speaker] || { label: turn.label || 'AI', role: turn.role || '', avatar: 'A' };
    var row = el('div', 'msg-agent is-' + speaker);
    var avatar = el('span', 'avatar avatar-' + speaker);
    avatar.textContent = meta.avatar;
    row.appendChild(avatar);
    var body = el('div', 'msg-body');
    var name = el('div', 'msg-name');
    name.textContent = meta.label + ' · ' + (turn.role || meta.role || '');
    body.appendChild(name);
    var bubble = el('div', 'bubble');
    bubble.textContent = turn.text || '';
    body.appendChild(bubble);
    var bits = [];
    if (turn.phase === 'join') bits.push('릴레이 합류');
    if (turn.model) bits.push(turn.model);
    if (turn.elapsed_ms != null) bits.push((turn.elapsed_ms / 1000).toFixed(1) + '초');
    if (turn.at) bits.push(timeLabel(turn.at));
    var metaLine = el('div', 'turn-meta');
    metaLine.textContent = bits.join(' · ');
    body.appendChild(metaLine);
    row.appendChild(body);
    return row;
  }

  function renderDebate(debate) {
    var host = $('debate-result');
    if (!host) return;
    host.innerHTML = '';
    if (!debate) {
      var empty = el('p', 'empty-note');
      empty.textContent = "아직 토론이 없습니다. 주제를 적고 '토론 시작'을 눌러 주세요.";
      host.appendChild(empty);
      return;
    }

    var head = el('div', 'card debate-head-card');
    var row = el('div', 'debate-head-row');
    var status = el('span', 'debate-status is-' + (debate.status || 'running'));
    status.textContent = debateStatusLabel(debate.status);
    row.appendChild(status);
    var right = el('span', 'debate-head-right');
    var meta = el('span', 'muted');
    meta.textContent = timeLabel(debate.created_at) + (debate.elapsed_ms != null ? ' · ' + (debate.elapsed_ms / 1000).toFixed(1) + '초' : '');
    right.appendChild(meta);
    var del = el('button', 'ghost-button debate-delete');
    del.type = 'button';
    del.dataset.action = 'delete-debate';
    del.dataset.id = debate.id;
    del.textContent = '삭제';
    right.appendChild(del);
    row.appendChild(right);
    head.appendChild(row);

    var topic = el('div', 'debate-topic-text');
    topic.textContent = debate.topic || '';
    head.appendChild(topic);

    var sub = el('div', 'debate-sub');
    sub.textContent = (debate.rounds || 1) + '라운드 · ' + (debate.participants || []).map(function (id) {
      return (DEBATE_META[id] && DEBATE_META[id].label) || id;
    }).join(', ');
    head.appendChild(sub);
    host.appendChild(head);

    var turns = debate.turns || [];
    if (turns.length) {
      var turnHost = el('div', 'debate-turns');
      var lastRound = 'init';
      turns.forEach(function (turn) {
        var roundKey = turn.phase === 'join' ? 'join' : 'r' + turn.round;
        if (roundKey !== lastRound) {
          lastRound = roundKey;
          var divider = el('div', 'group-divider');
          divider.textContent = turn.phase === 'join' ? '릴레이 합류' : (turn.round || 1) + '/' + (debate.rounds || 1) + '라운드';
          turnHost.appendChild(divider);
        }
        turnHost.appendChild(debateBubble(turn));
      });
      host.appendChild(turnHost);
    }

    var errors = debate.errors || [];
    if (errors.length) {
      var errCard = el('div', 'debate-error-card');
      var errTitle = el('strong');
      errTitle.textContent = '응답하지 못한 호출 ' + errors.length + '건';
      errCard.appendChild(errTitle);
      errors.forEach(function (e) {
        var where = [];
        if (e.round) where.push(e.round + '라운드');
        if (e.speaker) where.push((DEBATE_META[e.speaker] && DEBATE_META[e.speaker].label) || e.speaker);
        if (e.phase === 'summary') where.push('요약');
        var line = el('p');
        line.textContent = (where.length ? where.join(' · ') + ': ' : '') + (e.message || e.code || '오류');
        errCard.appendChild(line);
      });
      host.appendChild(errCard);
    }

    if (debate.summary && debate.summary.text) {
      var sumCard = el('div', 'debate-summary-card');
      var sumTitle = el('h3');
      sumTitle.textContent = '🤝 합의·결론 요약';
      sumCard.appendChild(sumTitle);
      var sumText = el('div', 'debate-summary-text');
      sumText.textContent = debate.summary.text;
      sumCard.appendChild(sumText);
      var sumBy = el('div', 'debate-summary-by');
      sumBy.textContent =
        (debate.summary.label || '') + ' · ' + (debate.summary.model || '') +
        (debate.summary.elapsed_ms != null ? ' · ' + (debate.summary.elapsed_ms / 1000).toFixed(1) + '초' : '');
      sumCard.appendChild(sumBy);
      host.appendChild(sumCard);
    }

    var requests = debate.relay_requests || [];
    if (requests.length) {
      var joined = {};
      (debate.joined || []).forEach(function (j) {
        joined[j.participant] = j;
      });
      var joinCard = el('div', 'debate-join-card');
      requests.forEach(function (r) {
        var isIn = !!joined[r.participant];
        var line = el('p');
        line.textContent = isIn
          ? '✅ ' + (r.label || r.participant) + ' 합류 완료 (' + timeLabel(joined[r.participant].at) + ')'
          : '⏳ ' + (r.label || r.participant) + ' 합류 대기 중 — 다음 폴링(최대 5분) 때 답이 이 토론에 붙습니다.';
        joinCard.appendChild(line);
      });
      host.appendChild(joinCard);
    }
  }

  // ---------- 입력창 ------------------------------------------------
  function setupComposer() {
    Array.prototype.forEach.call(document.querySelectorAll('#mode-toggle .seg'), function (button) {
      button.addEventListener('click', function () {
        state.mode = button.dataset.mode === 'meeting' ? 'meeting' : 'single';
        write(KEY_MODE, state.mode);
        applyComposerState();
      });
    });

    Array.prototype.forEach.call(document.querySelectorAll('#turn-pills .pill'), function (button) {
      button.addEventListener('click', function () {
        var turns = parseInt(button.dataset.turns, 10);
        if (TURN_CHOICES.indexOf(turns) === -1) return;
        state.turns = turns;
        write(KEY_TURNS, String(turns));
        applyComposerState();
      });
    });

    $('room-target').addEventListener('change', function (event) {
      state.target = event.target.value === 'muse' ? 'muse' : 'pickle';
      write(KEY_TARGET, state.target);
      syncDeskTargetChips();
    });

    $('room-send').addEventListener('click', sendRoom);
    $('room-input').addEventListener('keydown', function (event) {
      if (event.key === 'Enter' && !event.shiftKey) {
        event.preventDefault();
        sendRoom();
      }
    });
    $('room-input').addEventListener('input', autoGrow);

    $('tidy').addEventListener('click', function () {
      state.tidy = true;
      state.feedSignature = '';
      renderFeed();
      updateTidyButtons();
    });
    $('untidy').addEventListener('click', function () {
      state.tidy = false;
      state.feedSignature = '';
      renderFeed();
      updateTidyButtons();
    });

    $('logout').addEventListener('click', function () {
      signOut('로그아웃했습니다.');
    });

    document.addEventListener('visibilitychange', function () {
      if (document.hidden || !state.session) return;
      syncFeed(false);
      if (hasWaitingDesk()) pollDesk();
      if (currentPanel() === 'debate') {
        refreshDebateStatus();
        if (state.debate.currentId) openDebate(state.debate.currentId, true);
      }
      ackVisible();
    });
  }

  function loadComposerState() {
    var mode = read(KEY_MODE);
    if (mode === 'meeting' || mode === 'single') state.mode = mode;
    var turns = parseInt(read(KEY_TURNS), 10);
    if (TURN_CHOICES.indexOf(turns) !== -1) state.turns = turns;
    var target = read(KEY_TARGET);
    if (target === 'muse' || target === 'pickle') state.target = target;
    $('room-target').value = state.target;
    syncDeskTargetChips();
    applyComposerState();
    updateTidyButtons();
  }

  function applyComposerState() {
    Array.prototype.forEach.call(document.querySelectorAll('#mode-toggle .seg'), function (button) {
      button.classList.toggle('is-active', button.dataset.mode === state.mode);
    });
    Array.prototype.forEach.call(document.querySelectorAll('#turn-pills .pill'), function (button) {
      button.classList.toggle('is-active', parseInt(button.dataset.turns, 10) === state.turns);
    });
    $('turn-pills').hidden = state.mode !== 'meeting';
    $('room-target').hidden = state.mode !== 'single';
    $('room-input').placeholder =
      state.mode === 'meeting' ? '회의 주제를 적어 주세요 (예: 12월 제주 여행 계획)' : '한 번만 물어볼 내용을 적어 주세요';
  }

  function updateTidyButtons() {
    $('tidy').hidden = state.tidy;
    $('untidy').hidden = !state.tidy;
  }

  function autoGrow() {
    var input = $('room-input');
    input.style.height = 'auto';
    input.style.height = Math.min(input.scrollHeight, 140) + 'px';
  }

  function setComposerMessage(message, isInfo) {
    var node = $('room-message');
    if (!node) return;
    node.textContent = message || '';
    node.className = 'composer-message' + (isInfo ? ' is-info' : '');
  }

  function sendRoom() {
    if (state.busy) return;
    var input = $('room-input');
    var text = input.value.trim();
    if (!text) {
      setComposerMessage('내용을 적어 주세요.');
      input.focus();
      return;
    }
    var body;
    if (state.mode === 'meeting') {
      body = { message: text, meeting_turns: state.turns };
    } else {
      body = { message: text, meeting_turns: 1, target: state.target };
    }
    state.busy = true;
    $('room-send').disabled = true;
    setComposerMessage('보내는 중…', true);
    api('/api/muse-chat/send', { method: 'POST', body: body })
      .then(function (data) {
        input.value = '';
        autoGrow();
        state.tidy = false;
        updateTidyButtons();
        var item = data && data.item;
        if (item) {
          mergeIntoFeed([item]);
          if (item.max_turns === 1) {
            state.desk.unshift(item);
            state.deskSignature = '';
            renderDesk();
          }
        }
        setComposerMessage(
          state.mode === 'meeting'
            ? '🤝 ' + state.turns + '턴 자동 회의를 시작했습니다.'
            : '💬 ' + labelFor(body.target) + '에게 질문을 보냈습니다.',
          true
        );
        syncFeed(false);
      })
      .catch(function (err) {
        if (!err.sessionExpired) setComposerMessage(err.message);
      })
      .then(function () {
        state.busy = false;
        $('room-send').disabled = false;
      });
  }

  // ---------- 시작 ---------------------------------------------------
  function init() {
    init0();
  }

  function init0() {
    if (!RELAY || !CLIENT_ID) {
      showGate('', true);
      return;
    }
    var session = read(KEY_SESSION);
    if (!session) {
      showGate('', true);
      return;
    }
    state.session = session;
    state.email = read(KEY_EMAIL);
    api('/api/auth/me')
      .then(function (me) {
        if (me && me.email && me.email !== 'agent') {
          state.email = me.email;
          write(KEY_EMAIL, me.email);
        }
        enterApp();
      })
      .catch(function (err) {
        if (!err.sessionExpired) showGate('로그인 확인에 실패했습니다: ' + err.message);
      });
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
