'use strict';
const $ = (id) => document.getElementById(id);
let cards = [];
let me = null; // { player, plays }
let authMode = 'login';
let legacyLogin = false;
let adminState = null;
let adminSelectedPlayer = null;
let ranking = null;

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text != null) node.textContent = text;
  return node;
}
async function api(path, options) {
  const res = await fetch(path, Object.assign({
    headers: { 'Content-Type': 'application/json' },
    credentials: 'same-origin',
  }, options || {}));
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || ('Erreur ' + res.status));
  return data;
}
let toastTimer = null;
function toast(message) {
  const t = $('toast');
  t.textContent = message;
  t.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove('show'), 2600);
}
function formatDate(iso) {
  return new Date(iso).toLocaleString('fr-FR', { dateStyle: 'short', timeStyle: 'short' });
}
const RESULT_LABELS = {
  reussite: '✅ Réussite',
  tentative: '💪 Tentative',
  'banco-reussi': '🎲 Banco réussi',
  'banco-rate': '🎲 Banco raté',
  'hasard-reussi': '❓ Hasard réussi',
  'hasard-rate': '❓ Hasard raté',
  'quiz-reussi': '🧠 Quiz réussi',
  'quiz-tentative': '🧠 Quiz tenté',
  'hasard-quiz-reussi': '❓🧠 Hasard Quiz réussi',
  'hasard-quiz-rate': '❓🧠 Hasard Quiz raté',
};
const SUCCESS_RESULTS = new Set(['reussite', 'banco-reussi', 'hasard-reussi', 'quiz-reussi', 'hasard-quiz-reussi']);
function pointsText(points) {
  const sign = points > 0 ? '+' : '';
  return sign + points + ' point' + (Math.abs(points) > 1 ? 's' : '');
}

/* ---------- Authentification joueur ---------- */
function setAuthMode(mode) {
  authMode = mode;
  if (mode === 'register') legacyLogin = false;
  $('tab-login').classList.toggle('active', mode === 'login');
  $('tab-register').classList.toggle('active', mode === 'register');
  $('auth-submit').textContent = mode === 'login' ? 'Se connecter' : "S'inscrire et jouer";
  const register = mode === 'register';
  const legacy = mode === 'login' && legacyLogin;
  // Inscription : prénom, nom, pseudo, e-mail, code.
  // Connexion : pseudo + code, ou prénom + nom + code en secours.
  $('first-name-field').hidden = !(register || legacy);
  $('last-name-field').hidden = !(register || legacy);
  $('pseudo-field').hidden = legacy;
  $('pseudo-hint').hidden = !register;
  $('email-field').hidden = !register;
  $('email-hint').hidden = !register;
  $('auth-hint').hidden = !register;
  $('legacy-login-row').hidden = register;
  $('legacy-login-link').textContent = legacy
    ? 'Se connecter avec mon pseudo'
    : 'Compte créé avant les pseudos ou pseudo oublié ?';
  $('first-name').required = register || legacy;
  $('last-name').required = register || legacy;
  $('pseudo').required = !legacy;
  $('email').required = register;
  $('auth-error').textContent = '';
}
$('tab-login').addEventListener('click', () => setAuthMode('login'));
$('tab-register').addEventListener('click', () => setAuthMode('register'));
$('legacy-login-link').addEventListener('click', (event) => {
  event.preventDefault();
  legacyLogin = !legacyLogin;
  setAuthMode('login');
});
$('auth-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  $('auth-error').textContent = '';
  const payload = { code: $('code').value };
  if (authMode === 'register') {
    payload.firstName = $('first-name').value;
    payload.lastName = $('last-name').value;
    payload.pseudo = $('pseudo').value;
    payload.email = $('email').value;
  } else if (legacyLogin) {
    payload.firstName = $('first-name').value;
    payload.lastName = $('last-name').value;
  } else {
    payload.pseudo = $('pseudo').value;
  }
  try {
    await api(authMode === 'login' ? '/api/login' : '/api/register', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    await loadMe();
    toast(authMode === 'login' ? 'Bon retour !' : 'Bienvenue dans Les Batostyles et la lecture !');
  } catch (err) {
    $('auth-error').textContent = err.message;
  }
});
$('complete-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  $('complete-error').textContent = '';
  try {
    await api('/api/profile', {
      method: 'POST',
      body: JSON.stringify({
        pseudo: $('complete-pseudo').value,
        email: $('complete-email').value,
      }),
    });
    await loadMe();
    toast('Compte complété, à toi de jouer !');
  } catch (err) {
    $('complete-error').textContent = err.message;
  }
});
$('account-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  $('account-error').textContent = '';
  try {
    const data = await api('/api/profile', {
      method: 'POST',
      body: JSON.stringify({ email: $('account-email').value }),
    });
    me.player = data.player;
    render();
    toast('Adresse e-mail enregistrée.');
  } catch (err) {
    $('account-error').textContent = err.message;
  }
});
$('logout-btn').addEventListener('click', async () => {
  await api('/api/logout', { method: 'POST', body: '{}' }).catch(() => {});
  me = null;
  ranking = null;
  render();
});

/* ---------- Jeu ---------- */
async function loadCards() {
  const data = await api('/api/cards');
  cards = data.cards;
}
async function loadMe() {
  try { me = await api('/api/me'); }
  catch { me = null; }
  render();
}
function render() {
  const logged = Boolean(me);
  const needsCompletion = logged && me.player.needsProfileCompletion;
  $('auth-section').hidden = logged || !$('admin-section').hidden || !$('rules-section').hidden;
  $('complete-section').hidden = !needsCompletion;
  $('game-section').hidden = !logged || needsCompletion;
  $('player-bar').hidden = !logged;
  if (logged) {
    $('player-name').textContent = me.player.displayName;
    $('player-points').textContent = me.player.points + ' points';
    $('player-collection').textContent = '🃏 ' + me.player.distinctCards + ' / ' + me.player.totalCollectibleCards + ' cartes différentes';
    $('count-reussites').textContent = me.player.reussites;
    $('count-tentatives').textContent = me.player.tentatives;
    $('account-summary').textContent = 'Pseudo : ' + (me.player.pseudo || 'à choisir') +
      ' · ' + me.player.firstName + ' ' + me.player.lastName;
    if (document.activeElement !== $('account-email')) {
      $('account-email').value = me.player.email || '';
    }
    if (!needsCompletion) {
      renderCards();
      renderPlays(true, $('reussites-list'));
      renderPlays(false, $('tentatives-list'));
    }
  }
}
function successPoints(card) { return card.points != null ? card.points : card.tl; }
function renderCards() {
  const family = $('family-filter').value;
  const query = $('search').value.trim().toLocaleLowerCase('fr-FR');
  const grid = $('cards-grid');
  grid.replaceChildren();
  const visible = cards.filter((card) =>
    (!family || card.category === family) &&
    (!query || card.name.toLocaleLowerCase('fr-FR').includes(query)));
  if (!visible.length) {
    grid.appendChild(el('p', 'empty', 'Aucune carte ne correspond à ta recherche.'));
    return;
  }
  for (const card of visible) {
    const large = ['obstacle-1','obstacle-2','obstacle-3','obstacle-4'].includes(card.key);
    const box = el('article', large ? 'card card-large' : 'card');
    const img = el('img');
    img.src = card.image;
    img.alt = card.name;
    img.loading = 'lazy';
    box.appendChild(img);
    const meta = el('div', 'meta');
    const title = el('div', 'title', (card.number != null ? 'n°' + card.number + ' — ' : '') + card.name);
    if (card.typeLabel) title.appendChild(el('span', 'badge', card.typeLabel));
    meta.appendChild(title);
    meta.appendChild(el('div', 'sub',
      card.category + (card.pointsLabel ? ' · ' + card.pointsLabel
        : card.points != null ? ' · réussite : ' + card.points + ' points'
        : ' · TL ' + card.tl)));
    box.appendChild(meta);
    const actions = el('div', 'actions');
    const addBtn = (label, className, result, extra) => {
      const btn = el('button', className, label);
      btn.type = 'button';
      btn.addEventListener('click', () => recordPlay(card, result, btn, extra ? extra() : null));
      actions.appendChild(btn);
      return btn;
    };
    if (card.mode === 'banco1') {
      const picker = el('div', 'banco-picker');
      const select = el('select');
      select.setAttribute('aria-label', 'Carte lecture choisie pour le Banco');
      for (const lecture of cards.filter((c) => c.category === 'Lecture basique' || c.category === 'Lecture spéciale')) {
        const pts = successPoints(lecture);
        const opt = el('option', null,
          lecture.category + (lecture.number != null ? ' n°' + lecture.number : '') + ' — ' + lecture.name +
          ' (' + pts + ' points)');
        opt.value = lecture.key;
        select.appendChild(opt);
      }
      picker.appendChild(el('label', null, 'Ta carte lecture :'));
      picker.appendChild(select);
      box.appendChild(picker);
      const linked = () => ({ linkedCardKey: select.value });
      const okBtn = addBtn('', 'btn-reussite', 'banco-reussi', linked);
      const koBtn = addBtn('', 'btn-tentative', 'banco-rate', linked);
      const refreshLabels = () => {
        const lecture = cards.find((c) => c.key === select.value);
        const pts = lecture ? successPoints(lecture) : 0;
        okBtn.textContent = '🎲 Banco réussi +' + (pts * 10);
        koBtn.textContent = '🎲 Banco raté −' + pts;
      };
      select.addEventListener('change', refreshLabels);
      refreshLabels();
    } else if (card.mode === 'hasard') {
      const picker = el('div', 'banco-picker');
      const tirage = el('p', 'sub', 'Clique pour tirer une carte au hasard parmi les 20 cartes Lecture basique, ou demande un Quiz au hasard parmi les 20 cartes Quiz.');
      picker.appendChild(tirage);
      box.appendChild(picker);
      let designated = null;
      const drawBtn = el('button', 'btn-reussite', '❓ Tirer une carte au hasard');
      drawBtn.type = 'button';
      actions.appendChild(drawBtn);
      const linked = () => ({ linkedCardKey: designated ? designated.key : null });
      const okBtn = addBtn('', 'btn-reussite', 'hasard-reussi', linked);
      const koBtn = addBtn('', 'btn-tentative', 'hasard-rate', linked);
      okBtn.hidden = true; koBtn.hidden = true;
      drawBtn.addEventListener('click', () => {
        const pool = cards.filter((c) => c.category === 'Lecture basique');
        designated = pool[Math.floor(Math.random() * pool.length)];
        const pts = successPoints(designated);
        tirage.textContent = '🎲 Le hasard a désigné : ' + designated.category +
          (designated.number != null ? ' n°' + designated.number : '') + ' — ' + designated.name +
          ' (' + pts + ' points). Réalise-la, puis valide ton résultat !';
        okBtn.textContent = '❓ Hasard réussi +' + (pts * 100);
        koBtn.textContent = '❓ Hasard raté +' + (pts / 100);
        okBtn.hidden = false; koBtn.hidden = false;
        drawBtn.textContent = '❓ Tirer une autre carte au hasard';
      });
      const quizDrawBtn = el('button', 'btn-quiz', '🧠 Quiz au hasard');
      quizDrawBtn.type = 'button';
      quizDrawBtn.addEventListener('click', () => startQuiz({ hasard: true }, quizDrawBtn));
      actions.appendChild(quizDrawBtn);
    } else if (card.mode === 'quiz') {
      const playBtn = el('button', 'btn-quiz', '🧠 Jouer le quiz : 10 questions');
      playBtn.type = 'button';
      playBtn.addEventListener('click', () => startQuiz({ cardKey: card.key }, playBtn));
      actions.appendChild(playBtn);
    } else {
      addBtn('Réussite +' + successPoints(card), 'btn-reussite', 'reussite');
      addBtn('Tentative +1', 'btn-tentative', 'tentative');
    }
    box.appendChild(actions);
    grid.appendChild(box);
  }
}

/* ---------- Quiz ---------- */
let currentQuiz = null; // { sessionId, card, questions, viaHasard, done }
async function startQuiz(payload, button) {
  if (button) button.disabled = true;
  try {
    const data = await api('/api/quiz/start', { method: 'POST', body: JSON.stringify(payload) });
    currentQuiz = Object.assign({ done: false }, data);
    renderQuiz();
    $('quiz-section').hidden = false;
    $('quiz-section').scrollIntoView({ behavior: 'smooth', block: 'start' });
  } catch (err) {
    toast(err.message);
  } finally {
    if (button) button.disabled = false;
  }
}
function quizAnsweredCount() {
  if (!currentQuiz) return 0;
  let count = 0;
  currentQuiz.questions.forEach((item, qi) => {
    const checked = document.querySelectorAll('input[name="quiz-q' + qi + '"]:checked');
    if (checked.length) count++;
  });
  return count;
}
function refreshQuizProgress() {
  const done = quizAnsweredCount();
  $('quiz-progress').textContent = done + ' / ' + currentQuiz.questions.length + ' questions répondues.';
  $('quiz-submit').disabled = done !== currentQuiz.questions.length;
}
function renderQuiz() {
  const card = currentQuiz.card;
  $('quiz-title').textContent = '🧠 Quiz n°' + card.number + ' — ' + card.name;
  $('quiz-intro').textContent = (currentQuiz.viaHasard
    ? 'La carte Hasard a désigné ce quiz ! Thème : ' + card.typeLabel + '. '
    : 'Thème : ' + card.typeLabel + '. ') +
    '10 questions, 4 choix, parfois plusieurs bonnes réponses (c’est indiqué dans la question). ' +
    '10 points par bonne réponse, 1000 points si tu fais un sans-faute. ' +
    (currentQuiz.viaHasard
      ? 'Au moins 5 bonnes réponses : score du quiz × 100. En dessous : score ÷ 100.'
      : 'La carte entre dans ta collection à partir de 5 bonnes réponses.');
  $('quiz-error').textContent = '';
  $('quiz-result').replaceChildren();
  $('quiz-submit').hidden = false;
  $('quiz-replay').hidden = true;
  const container = $('quiz-questions');
  container.replaceChildren();
  currentQuiz.questions.forEach((item, qi) => {
    const box = el('fieldset', 'quiz-question');
    const legend = el('legend', null, 'Question ' + (qi + 1) + ' / 10 — ' + item.q);
    box.appendChild(legend);
    if (item.multi) box.appendChild(el('p', 'hint', 'Plusieurs bonnes réponses possibles : coche-les toutes !'));
    item.choices.forEach((choice, ci) => {
      const label = el('label', 'quiz-choice');
      const input = el('input');
      input.type = item.multi ? 'checkbox' : 'radio';
      input.name = 'quiz-q' + qi;
      input.value = String(ci);
      input.addEventListener('change', refreshQuizProgress);
      label.appendChild(input);
      label.appendChild(document.createTextNode(' ' + choice));
      box.appendChild(label);
    });
    container.appendChild(box);
  });
  refreshQuizProgress();
}
$('quiz-submit').addEventListener('click', async () => {
  if (!currentQuiz || currentQuiz.done) return;
  const answers = currentQuiz.questions.map((item, qi) =>
    Array.from(document.querySelectorAll('input[name="quiz-q' + qi + '"]:checked')).map((i) => Number(i.value)));
  $('quiz-submit').disabled = true;
  $('quiz-error').textContent = '';
  try {
    const data = await api('/api/quiz/submit', {
      method: 'POST',
      body: JSON.stringify({ sessionId: currentQuiz.sessionId, answers }),
    });
    currentQuiz.done = true;
    me.plays.push(data.play);
    me.player = data.player;
    ranking = null;
    render();
    $('quiz-section').hidden = false;
    renderQuizResult(data);
    toast((RESULT_LABELS[data.play.result] || 'Quiz') + ' : ' + pointsText(data.play.points) + ' !');
  } catch (err) {
    $('quiz-error').textContent = err.message;
    refreshQuizProgress();
  }
});
function renderQuizResult(data) {
  $('quiz-submit').hidden = true;
  $('quiz-replay').hidden = false;
  $('quiz-progress').textContent = '';
  const container = $('quiz-result');
  container.replaceChildren();
  const headline = data.correctCount === 10
    ? '🏆 Sans faute : 10/10, tu gagnes 1000 points de quiz !'
    : 'Tu as ' + data.correctCount + ' / 10 bonnes réponses, soit ' + data.quizPoints + ' points de quiz.';
  container.appendChild(el('h3', null, headline));
  container.appendChild(el('p', null,
    'Points gagnés : ' + pointsText(data.play.points) + '. ' +
    (data.success
      ? 'Bravo, la carte Quiz rejoint ta collection' + (data.viaHasard ? ', avec la carte Hasard !' : ' !')
      : 'En dessous de 5 bonnes réponses, la carte n’entre pas encore dans ta collection. Rejoue, les questions se renouvellent !')));
  data.corrections.forEach((item, qi) => {
    const box = el('div', 'quiz-correction ' + (item.ok ? 'ok' : 'ko'));
    box.appendChild(el('p', null, (item.ok ? '✅ ' : '❌ ') + 'Question ' + (qi + 1) + ' — ' + item.q));
    const list = el('ul');
    item.choices.forEach((choice, ci) => {
      const isCorrect = item.correct.includes(ci);
      const isChosen = item.chosen.includes(ci);
      const li = el('li', isCorrect ? 'correct' : (isChosen ? 'wrong' : null),
        (isCorrect ? '✔ ' : (isChosen ? '✘ ' : '· ')) + choice +
        (isChosen ? ' (ta réponse)' : ''));
      list.appendChild(li);
    });
    box.appendChild(list);
    container.appendChild(box);
  });
}
$('quiz-replay').addEventListener('click', () => {
  if (!currentQuiz) return;
  startQuiz(currentQuiz.viaHasard ? { hasard: true } : { cardKey: currentQuiz.card.key }, $('quiz-replay'));
});
$('quiz-close').addEventListener('click', () => {
  $('quiz-section').hidden = true;
  currentQuiz = null;
});

async function recordPlay(card, result, button, extra) {
  button.disabled = true;
  try {
    const data = await api('/api/plays', {
      method: 'POST',
      body: JSON.stringify(Object.assign({ cardKey: card.key, result }, extra || {})),
    });
    me.plays.push(data.play);
    me.player = data.player;
    ranking = null;
    render();
    toast((RESULT_LABELS[result] || result) + ' : ' + pointsText(data.play.points) + ' !');
  } catch (err) {
    toast(err.message);
  } finally {
    button.disabled = false;
  }
}
function playBox(play, extra) {
  const box = el('article', 'play');
  if (play.image) {
    const img = el('img');
    img.src = play.image;
    img.alt = play.cardName;
    img.loading = 'lazy';
    box.appendChild(img);
  }
  const meta = el('div', 'meta');
  meta.appendChild(el('div', null,
    (RESULT_LABELS[play.result] || play.result) +
    ' — ' + (play.number != null ? 'n°' + play.number + ' ' : '') + play.cardName));
  if (play.detail) meta.appendChild(el('div', 'sub', play.detail));
  meta.appendChild(el('div', null, pointsText(play.points) + ' · ' + formatDate(play.createdAt)));
  if (extra) meta.appendChild(extra);
  box.appendChild(meta);
  return box;
}
function renderPlays(success, container) {
  container.replaceChildren();
  const list = me.plays.filter((p) => SUCCESS_RESULTS.has(p.result) === success).slice().reverse();
  if (!list.length) {
    container.appendChild(el('p', 'empty',
      success ? 'Aucune réussite pour le moment. À toi de jouer !' : 'Aucune tentative pour le moment.'));
    return;
  }
  for (const play of list) container.appendChild(playBox(play));
}
async function loadRanking() {
  try { ranking = await api('/api/ranking'); }
  catch { ranking = null; }
  renderRanking();
}
function renderRanking() {
  const container = $('ranking-list');
  container.replaceChildren();
  if (!ranking || !ranking.players.length) {
    $('ranking-summary').textContent = '';
    container.appendChild(el('p', 'empty', 'Aucun participant pour le moment.'));
    return;
  }
  $('ranking-summary').textContent = 'Classement par points gagnés. À égalité, le plus de cartes différentes collectionnées passe devant.';
  const table = el('table');
  const head = el('tr');
  for (const label of ['#', 'Participant', 'Points', 'Cartes différentes', 'Réussites', 'Tentatives']) {
    head.appendChild(el('th', null, label));
  }
  table.appendChild(head);
  ranking.players.forEach((player, index) => {
    const row = el('tr', me && player.id === me.player.id ? 'current-player' : null);
    row.appendChild(el('td', null, String(index + 1)));
    row.appendChild(el('td', null, player.displayName));
    row.appendChild(el('td', null, String(player.points)));
    row.appendChild(el('td', null, player.distinctCards + ' / ' + player.totalCollectibleCards));
    row.appendChild(el('td', null, String(player.reussites)));
    row.appendChild(el('td', null, String(player.tentatives)));
    table.appendChild(row);
  });
  container.appendChild(table);
}
document.querySelectorAll('.tabs button').forEach((button) => {
  button.addEventListener('click', () => {
    document.querySelectorAll('.tabs button').forEach((b) => b.classList.toggle('active', b === button));
    for (const tab of ['cards', 'reussites', 'tentatives', 'classement', 'regles']) {
      $('tab-' + tab).hidden = tab !== button.dataset.tab;
    }
    if (button.dataset.tab === 'classement') loadRanking();
    if (button.dataset.tab === 'regles') {
      $('tab-regles').appendChild($('rules-section'));
      $('rules-section').hidden = false;
      $('rules-back-row').hidden = true;
    }
  });
});
$('family-filter').addEventListener('change', renderCards);
$('search').addEventListener('input', renderCards);

/* ---------- Règles du jeu (avant connexion) ---------- */
$('show-rules-auth').addEventListener('click', (event) => {
  event.preventDefault();
  document.querySelector('main').appendChild($('rules-section'));
  $('auth-section').hidden = true;
  $('rules-section').hidden = false;
  $('rules-back-row').hidden = false;
});
$('rules-back').addEventListener('click', () => {
  $('rules-section').hidden = true;
  render();
});

/* ---------- Administration ---------- */
$('show-admin').addEventListener('click', (event) => {
  event.preventDefault();
  $('auth-section').hidden = true;
  $('admin-section').hidden = false;
  loadAdminState();
});
$('admin-back').addEventListener('click', () => {
  $('admin-section').hidden = true;
  render();
});
$('admin-login-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  $('admin-error').textContent = '';
  try {
    await api('/api/admin/login', {
      method: 'POST',
      body: JSON.stringify({ password: $('admin-password').value }),
    });
    $('admin-password').value = '';
    await loadAdminState();
  } catch (err) {
    $('admin-error').textContent = err.message;
  }
});
$('admin-logout').addEventListener('click', async () => {
  await api('/api/admin/logout', { method: 'POST', body: '{}' }).catch(() => {});
  adminState = null;
  adminSelectedPlayer = null;
  $('admin-new-code').hidden = true;
  $('admin-new-code').replaceChildren();
  $('admin-panel').hidden = true;
  $('admin-login-form').hidden = false;
});
async function loadAdminState() {
  try {
    adminState = await api('/api/admin/state');
  } catch {
    adminState = null;
  }
  $('admin-login-form').hidden = Boolean(adminState);
  $('admin-panel').hidden = !adminState;
  if (adminState) renderAdmin();
}
function renderAdmin() {
  const container = $('admin-ranking');
  container.replaceChildren();
  if (!adminState.players.length) {
    container.appendChild(el('p', 'empty', 'Aucun joueur inscrit pour le moment.'));
  } else {
    const table = el('table');
    const head = el('tr');
    for (const label of ['#', 'Pseudo', 'Joueur', 'Adresse e-mail', 'Points', 'Cartes différentes', 'Réussites', 'Tentatives', 'Dernière partie', '']) {
      head.appendChild(el('th', null, label));
    }
    table.appendChild(head);
    adminState.players.forEach((player, index) => {
      const row = el('tr', 'clickable');
      row.title = "Voir l'historique de ce joueur";
      row.appendChild(el('td', null, String(index + 1)));
      row.appendChild(el('td', null, player.pseudo || '(à compléter)'));
      row.appendChild(el('td', null, player.firstName + ' ' + player.lastName));
      const emailCell = el('td');
      if (player.email) {
        const mail = el('a', null, player.email);
        mail.href = 'mailto:' + player.email;
        mail.addEventListener('click', (event) => event.stopPropagation());
        emailCell.appendChild(mail);
      } else {
        emailCell.textContent = '—';
      }
      row.appendChild(emailCell);
      row.appendChild(el('td', null, String(player.points)));
      row.appendChild(el('td', null, player.distinctCards + ' / ' + player.totalCollectibleCards));
      row.appendChild(el('td', null, String(player.reussites)));
      row.appendChild(el('td', null, String(player.tentatives)));
      row.appendChild(el('td', null, player.lastPlayedAt ? formatDate(player.lastPlayedAt) : '—'));
      const cell = el('td');
      const newCode = el('button', null, 'Nouveau code');
      newCode.type = 'button';
      newCode.addEventListener('click', async (event) => {
        event.stopPropagation();
        if (!confirm('Générer un nouveau code pour ' + (player.pseudo || player.firstName) +
            ' ? Son ancien code ne fonctionnera plus et il sera déconnecté.')) return;
        try {
          const data = await api('/api/admin/players/' + player.id + '/new-code',
            { method: 'POST', body: '{}' });
          const box = $('admin-new-code');
          box.replaceChildren();
          box.appendChild(el('p', null,
            'Nouveau code de ' + (data.player.pseudo || data.player.firstName) +
            ' (affiché une seule fois, copie-le maintenant' +
            (data.player.email ? ' et envoie-le à ' + data.player.email : '') + ') :'));
          const codeLine = el('p', 'new-code-value', data.temporaryCode);
          box.appendChild(codeLine);
          const copy = el('button', null, 'Copier le code');
          copy.type = 'button';
          copy.addEventListener('click', async () => {
            try { await navigator.clipboard.writeText(data.temporaryCode); toast('Code copié.'); }
            catch { toast('Copie impossible : recopie le code à la main.'); }
          });
          box.appendChild(copy);
          box.hidden = false;
          box.scrollIntoView({ behavior: 'smooth', block: 'center' });
        } catch (err) {
          toast(err.message);
        }
      });
      cell.appendChild(newCode);
      const del = el('button', null, 'Supprimer');
      del.type = 'button';
      del.addEventListener('click', async (event) => {
        event.stopPropagation();
        if (!confirm('Supprimer ' + player.firstName + ' ' + player.lastName + ' et toutes ses validations ?')) return;
        await api('/api/admin/players/' + player.id, { method: 'DELETE' });
        if (adminSelectedPlayer === player.id) adminSelectedPlayer = null;
        await loadAdminState();
      });
      cell.appendChild(del);
      row.appendChild(cell);
      row.addEventListener('click', () => {
        adminSelectedPlayer = adminSelectedPlayer === player.id ? null : player.id;
        renderAdmin();
      });
      table.appendChild(row);
    });
    container.appendChild(table);
  }
  const history = $('admin-history');
  history.replaceChildren();
  const selected = adminState.players.find((p) => p.id === adminSelectedPlayer);
  $('admin-history-title').textContent = selected
    ? 'Historique de ' + (selected.pseudo || selected.firstName) + ' (' + selected.firstName + ' ' + selected.lastName + ') (clique à nouveau sur la ligne pour tout afficher)'
    : 'Historique de tous les joueurs';
  const nameById = new Map(adminState.players.map((p) => [p.id,
    (p.pseudo ? p.pseudo + ' (' : '') + p.firstName + ' ' + p.lastName + (p.pseudo ? ')' : '')]));
  const plays = adminState.plays.filter((p) => !adminSelectedPlayer || p.playerId === adminSelectedPlayer);
  if (!plays.length) {
    history.appendChild(el('p', 'empty', 'Aucune validation pour le moment.'));
    return;
  }
  for (const play of plays) {
    const extra = el('div');
    extra.appendChild(el('div', null, 'Joueur : ' + (nameById.get(play.playerId) || 'inconnu')));
    const del = el('button', null, 'Supprimer cette validation');
    del.type = 'button';
    del.addEventListener('click', async () => {
      if (!confirm('Supprimer cette validation ? Ses points seront retirés.')) return;
      await api('/api/admin/plays/' + play.id, { method: 'DELETE' });
      await loadAdminState();
    });
    extra.appendChild(del);
    history.appendChild(playBox(play, extra));
  }
}

/* ---------- Démarrage ---------- */
setAuthMode('login');
(async () => {
  await loadCards().catch(() => { cards = []; });
  await loadMe();
})();

/* ---------- Version installable (application sur smartphone) ---------- */
(function initInstall() {
  const box = $('install-box');
  if (!box) return;

  const isStandalone = window.matchMedia('(display-mode: standalone)').matches
    || window.navigator.standalone === true;
  if (isStandalone) return; // déjà installée et ouverte depuis l'icône

  let dismissed = false;
  try { dismissed = localStorage.getItem('batostyles-install-dismissed') === '1'; } catch (e) { /* stockage indisponible */ }
  if (dismissed) return;

  const isIos = /iphone|ipad|ipod/i.test(window.navigator.userAgent)
    || (window.navigator.platform === 'MacIntel' && window.navigator.maxTouchPoints > 1);
  let deferredPrompt = null;

  const showBox = () => { box.hidden = false; };

  // Android / Chrome : le navigateur propose l'installation.
  window.addEventListener('beforeinstallprompt', (event) => {
    event.preventDefault();
    deferredPrompt = event;
    $('install-btn').hidden = false;
    showBox();
  });

  // iPhone / iPad : pas de bouton automatique, on montre les étapes Safari.
  if (isIos) showBox();

  $('install-btn').addEventListener('click', async () => {
    if (!deferredPrompt) {
      $('install-help').hidden = false;
      return;
    }
    deferredPrompt.prompt();
    const choice = await deferredPrompt.userChoice.catch(() => null);
    deferredPrompt = null;
    if (choice && choice.outcome === 'accepted') box.hidden = true;
  });

  $('install-help-btn').addEventListener('click', () => {
    const help = $('install-help');
    help.hidden = !help.hidden;
  });

  $('install-dismiss').addEventListener('click', () => {
    box.hidden = true;
    try { localStorage.setItem('batostyles-install-dismissed', '1'); } catch (e) { /* stockage indisponible */ }
  });

  window.addEventListener('appinstalled', () => { box.hidden = true; });
})();

if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/sw.js').catch(() => { /* le site marche sans */ });
  });
}
