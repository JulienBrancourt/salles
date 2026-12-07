/* EDT_v2 – Planning des salles Citadelle (grille horaire 8h–20h)
 * Entrée : export « Disponibilité des salles (JJ_MM_AAAA - 08_00 à 20_00 - … min).csv »
 *   (colonnes Site, Nom, Début, Fin, Catégorie, Matière(s), Personnel, Remarques…, une journée par fichier,
 *   la date étant lue dans le préambule « Date;JJ/MM/AAAA »).
 * + data.json (liste des salles, pour afficher aussi les salles libres).
 * Seules les salles Citadelle (nom commençant par « CIT- ») sont affichées.
 */
(function () {
  'use strict';

  var H_START = 8 * 60;            // 08:00
  var H_END = 20 * 60;             // 20:00
  var SPAN = H_END - H_START;
  // Ordre d'impression : [bâtiment, nombre d'exemplaires]. 'Global' = toutes les salles.
  var PRINT_PLAN = [['Global', 1], ['B', 1], ['C', 1], ['D', 1], ['E', 3], ['F', 3], ['G', 3], ['H', 1], ['J', 1]];
  var DAYS = ['lundi', 'mardi', 'mercredi', 'jeudi', 'vendredi', 'samedi', 'dimanche'];

  var $file = document.getElementById('file');
  var $print = document.getElementById('print');
  var $status = document.getElementById('status');
  var $out = document.getElementById('out');
  var $json = document.getElementById('jsonfile');
  var $jsonLabel = document.getElementById('jsonlabel');
  var $print_out = document.getElementById('print-out');

  var rooms = null;                // [{key, nom, code, batiment}]
  var lastState = null;            // {days:[{day,events,weeks}], roomList, title} du dernier rendu
  var lastCsv = null;              // dernier CSV lu (pour re-rendu après chargement de data.json)

  /* ---------- Utilitaires ---------- */

  function el(tag, cls, text) {
    var e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text != null) e.textContent = text;
    return e;
  }

  function toMin(hhmm) {
    var m = /^(\d{1,2}):(\d{2})/.exec(hhmm || '');
    return m ? (+m[1]) * 60 + (+m[2]) : null;
  }

  function fmt(min) {
    return String(Math.floor(min / 60)).padStart(2, '0') + ':' + String(min % 60).padStart(2, '0');
  }

  // Clé normalisée d'une salle : "CIT-B002 - 90 max", "CITA- G121 - 8 max", "CIT-J-101 …" -> "B002", "G121", "J101", "Hall B"
  var ROOM_RE = /(?:CITA?-|Citadelle_)\s*(Hall\s*[A-Z]|[A-Z]-?\d+)/i;   // formats « CIT-B002 » (ancien) et « Citadelle_B002_… » (nouveau)
  function roomKey(s) {
    var m = ROOM_RE.exec(s || '');
    if (!m) return null;
    var k = m[1].replace(/-/g, '');
    if (/^hall/i.test(k)) return 'Hall ' + k.replace(/^hall\s*/i, '').toUpperCase();
    return k.toUpperCase();
  }

  // Libellé d'affichage : « Citadelle_E000_Hall » -> « E000 Hall », « Citadelle_C002_Amphi_Henri_de_Rouvroy » -> « C002 Amphi Henri de Rouvroy »
  function roomLabel(raw) {
    var m = /Citadelle_(.+)$/i.exec((raw || '').trim());
    return m ? m[1].replace(/_+/g, ' ').trim() : null;
  }

  // Bâtiment d'une salle : « B002 » -> B ; « Hall E » -> E (le hall est rattaché à son bâtiment)
  function buildingOf(key) {
    return /^Hall/i.test(key) ? key.replace(/^Hall\s*/i, '').charAt(0).toUpperCase() : key.charAt(0);
  }

  // Tri par bâtiment ; dans un bâtiment, le hall en premier puis les salles par numéro
  function sortRooms(a, b) {
    var ba = buildingOf(a.key), bb = buildingOf(b.key);
    if (ba !== bb) return ba.localeCompare(bb, 'fr');
    var ha = /^Hall/.test(a.key), hb = /^Hall/.test(b.key);
    if (ha !== hb) return ha ? -1 : 1;
    return a.key.localeCompare(b.key, 'fr', { numeric: true });
  }

  /* ---------- Lecture du CSV ---------- */

  function decode(buf) {
    try {
      return new TextDecoder('utf-8', { fatal: true }).decode(buf).replace(/^\uFEFF/, '');
    } catch (e) {
      return new TextDecoder('windows-1252').decode(buf).replace(/^\u00EF\u00BB\u00BF/, '');
    }
  }

  function parseCSV(text) {
    var rows = [], row = [], cur = '', q = false, i, c;
    var head = text.split('\n', 40).join('\n');
    var sep = ';', best = -1;
    [';', ',', '\t'].forEach(function (c) {
      var n = head.split(c).length;
      if (n > best) { best = n; sep = c; }
    });
    for (i = 0; i < text.length; i++) {
      c = text[i];
      if (q) {
        if (c === '"') {
          var nx = text[i + 1];
          if (nx === '"') { cur += '"'; i++; }
          // un guillemet ne ferme le champ que s'il est suivi d'un séparateur / fin de ligne / fin de fichier ;
          // sinon c'est un guillemet « sauvage » à l'intérieur du texte (ex. : NIVEAU "APPLICATE")
          else if (nx === undefined || nx === sep || nx === '\n' || nx === '\r') q = false;
          else cur += c;
        } else cur += c;
      } else if (c === '"' && cur === '') q = true;   // ouverture seulement en début de champ
      else if (c === sep) { row.push(cur); cur = ''; }
      else if (c === '\n') { row.push(cur); rows.push(row); row = []; cur = ''; }
      else if (c !== '\r') cur += c;
    }
    if (cur !== '' || row.length) { row.push(cur); rows.push(row); }
    return rows;
  }

  function norm(x) {
    return String(x || '').replace(/^\uFEFF|^\u00EF\u00BB\u00BF/, '').trim().toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
  }

  function pad(n) { return (n < 10 ? '0' : '') + n; }

  // Numéro de semaine ISO (même numérotation que l'ancien export : 03/12/2026 -> 49)
  function isoWeek(d) {
    var t = new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()));
    var n = t.getUTCDay() || 7;
    t.setUTCDate(t.getUTCDate() + 4 - n);
    var y0 = new Date(Date.UTC(t.getUTCFullYear(), 0, 1));
    return Math.ceil(((t - y0) / 86400000 + 1) / 7);
  }

  // "03/12/2026" ou "03_12_2026" -> Date locale
  function parseDate(s) {
    var m = /(\d{1,2})[\/_.-](\d{1,2})[\/_.-](\d{4})/.exec(s || '');
    return m ? new Date(+m[3], +m[2] - 1, +m[1]) : null;
  }

  // Personnel, ou à défaut « Enseignant : X » des remarques
  function staffOf(personnel, remarques) {
    if (personnel) return personnel.replace(/\s*;\s*/g, ', ');
    var m = /enseignant\s*:\s*([^;\n]+)/i.exec(remarques || '');
    return m ? m[1].trim() : '';
  }

  // Ligne d'en-têtes : contient « site » et « nom » (n'importe où, accents/casse ignorés)
  function isHeader(low) { return low.indexOf('site') >= 0 && low.indexOf('nom') >= 0; }

  // Repère les colonnes par leur nom ; à défaut, par leur position par rapport à « Nom »
  // (ordre de l'export : Nom, Capacité, ID, Début, Fin, Durée, Catégorie, Matière(s), Personnel, Groupe(s), Département, Remarques)
  function headerCols(low) {
    var nom = low.indexOf('nom');
    function find(re, off) {
      for (var i = 0; i < low.length; i++) if (re.test(low[i])) return i;
      return nom + off;
    }
    return {
      nom: nom,
      start: find(/^d.{0,3}but$/, 3),
      end: find(/^fin$/, 4),
      cat: find(/^cat.{0,3}gorie$/, 6),
      module: find(/^mati.{0,3}re/, 7),
      personnel: find(/^personnel$/, 8),
      remarks: find(/^remarque/, 11)
    };
  }

  function parseEvents(rows, fileName) {
    // Préambule : titre (1re ligne) + date (ligne « Date ; JJ/MM/AAAA »)
    var title = '', date = null, i;
    for (i = 0; i < rows.length; i++) {
      var cells = rows[i].map(norm);
      if (isHeader(cells)) break;
      var fi = cells.findIndex(Boolean);
      if (fi < 0) continue;
      if (!title) title = rows[i][fi].replace(/^\uFEFF|^\u00EF\u00BB\u00BF/, '').trim();
      if (cells[fi] === 'date' && !date) date = parseDate(rows[i].slice(fi + 1).join(' '));
    }
    if (!date) date = parseDate(fileName);
    if (!date) throw new Error("Date introuvable (ligne « Date » du fichier ou date dans le nom du fichier attendue).");
    var day = DAYS[(date.getDay() + 6) % 7];
    var weeks = String(isoWeek(date));
    var dateStr = pad(date.getDate()) + '/' + pad(date.getMonth() + 1) + '/' + date.getFullYear();
    title = (title || 'Salles réservées') + ' – ' + day + ' ' + dateStr;

    var events = [], skipped = 0, other = 0, cols = null, found = false;
    rows.forEach(function (r) {
      var low = r.map(norm);
      // En-têtes (répétés pour chaque « Coordination … » du fichier)
      if (isHeader(low)) { cols = headerCols(low); found = true; return; }
      if (!cols || !r.some(function (x) { return x.trim(); })) return;
      function g(n) { return cols[n] < 0 ? '' : (r[cols[n]] || '').trim(); }
      var nom = g('nom');
      if (!nom) return;                                  // titre de section (« Coordination … ») ou ligne vide
      var key = roomKey(nom);
      if (!key) { other++; return; }                     // salle hors Citadelle : ignorée
      var s = toMin(g('start')), e = toMin(g('end'));
      if (s == null || e == null || e <= s) { skipped++; return; }
      events.push({
        day: day, start: s, end: e, weeks: weeks,
        category: g('cat'), module: g('module'),
        staff: staffOf(g('personnel'), g('remarks')),
        rooms: [key], roomsRaw: nom
      });
    });
    if (!found) throw new Error("En-têtes introuvables (colonnes Site, Nom, Début, Fin… attendues). Début du fichier lu : " +
      rows.slice(0, 6).map(function (r) { return r.slice(0, 4).join('|'); }).join(' // ').slice(0, 300));
    return { title: title, events: events, skipped: skipped, other: other };
  }

  /* ---------- Libellés des créneaux ---------- */

  // Plusieurs matières possibles, séparées par « ; »
  function moduleNames(mod) {
    return mod.split(';').map(function (m) { return m.trim(); }).filter(Boolean).join(' / ');
  }

  function typeClass(cat) {
    var c = cat.toLowerCase();
    if (c.indexOf('indispon') === 0) return 'indispo';
    if (c.indexOf('distanciel') >= 0) return 'dist';
    if (c.indexOf('cm/td') === 0) return 'cmtd';
    if (c.indexOf('cm') === 0) return 'cm';
    if (c.indexOf('td') === 0) return 'td';
    if (c.indexOf('tp') === 0) return 'tp';
    return 'autre';
  }

  /* ---------- Rendu ---------- */

  function assignLanes(list) {
    list.sort(function (a, b) { return a.s - b.s || a.e - b.e; });
    var ends = [];
    list.forEach(function (ev) {
      var l = 0;
      while (l < ends.length && ends[l] > ev.s) l++;
      ends[l] = ev.e;
      ev.lane = l;
    });
    return ends.length;
  }

  function dedupe(list) {
    var seen = {};
    return list.filter(function (ev) {
      var k = [ev.start, ev.end, ev.category, ev.module, ev.staff].join('|');
      if (seen[k]) return false;
      return (seen[k] = true);
    });
  }

  function hoursHeader() {
    var wrap = el('div', 'edt-hours');
    for (var h = H_START / 60; h < H_END / 60; h++) wrap.appendChild(el('span', null, h + 'h'));
    return wrap;
  }

  function renderDay(day, events, roomList, weeks, prefix) {
    var sec = el('section', 'edt-day');
    var t = day.charAt(0).toUpperCase() + day.slice(1);
    sec.appendChild(el('h2', null, (prefix ? prefix + ' – ' : '') + t + (weeks.length ? ' – semaine' + (weeks.length > 1 ? 's ' : ' ') + weeks.join(', ') : '')));

    var byRoom = {};
    events.forEach(function (ev) {
      ev.rooms.forEach(function (k) { (byRoom[k] = byRoom[k] || []).push(ev); });
    });

    var table = el('table', 'edt-table');
    var thead = el('thead');
    var trh = el('tr');
    trh.appendChild(el('th', 'edt-roomh', 'Salle'));
    var thh = el('th', 'edt-timeh');
    thh.appendChild(hoursHeader());
    trh.appendChild(thh);
    thead.appendChild(trh);
    table.appendChild(thead);

    var tbody = el('tbody');
    var lastB = null, used = 0;
    roomList.forEach(function (room) {
      var b = buildingOf(room.key);
      if (b !== lastB) {
        var trb = el('tr', 'edt-bld');
        var tdb = el('td', null, 'Bâtiment ' + b);
        tdb.colSpan = 2;
        trb.appendChild(tdb);
        tbody.appendChild(trb);
        lastB = b;
      }
      var tr = el('tr', 'edt-row');
      var th = el('th', 'edt-room', room.label);
      th.title = room.title || room.label;
      tr.appendChild(th);
      var td = el('td', 'edt-line');

      var list = dedupe(byRoom[room.key] || []).map(function (ev) {
        return { ev: ev, s: Math.max(ev.start, H_START), e: Math.min(ev.end, H_END) };
      }).filter(function (x) { return x.e > x.s; });
      var lanes = assignLanes(list);
      if (lanes) used++;
      td.style.setProperty('--lanes', Math.max(lanes, 0));
      if (!lanes) tr.classList.add('edt-free');

      list.forEach(function (x) {
        var ev = x.ev;
        var cls = typeClass(ev.category);
        var blk = el('div', 'edt-ev edt-' + cls);
        blk.style.left = ((x.s - H_START) / SPAN * 100) + '%';
        blk.style.width = ((x.e - x.s) / SPAN * 100) + '%';
        blk.style.setProperty('--lane', x.lane);
        if (ev.start < H_START) blk.classList.add('edt-cut-l');
        if (ev.end > H_END) blk.classList.add('edt-cut-r');

        var names = moduleNames(ev.module);
        var line1 = cls === 'indispo' ? 'Indisponible' : (names ? names + ' · ' + ev.category : ev.category);
        blk.appendChild(el('span', 'edt-l1', line1));
        var teacher = cls === 'indispo' ? '' : ev.staff;
        blk.appendChild(el('span', 'edt-l2', fmt(ev.start) + '–' + fmt(ev.end) + (teacher ? ' · ' + teacher : '')));
        blk.title = [ev.category, ev.module, fmt(ev.start) + '–' + fmt(ev.end),
          teacher && 'Enseignant : ' + teacher, 'Salle(s) : ' + ev.roomsRaw].filter(Boolean).join('\n');
        td.appendChild(blk);
      });
      tr.appendChild(td);
      tbody.appendChild(tr);
    });
    table.appendChild(tbody);
    sec.appendChild(table);
    return { node: sec, used: used };
  }

  function render(csv) {
    $out.textContent = '';
    var data = parseEvents(csv.rows, csv.name);
    var base = rooms ? rooms.slice() : [];
    var known = {};
    base.forEach(function (r) { known[r.key] = true; });

    // Salles du CSV absentes de data.json : ajoutées en fin de liste pour ne rien perdre
    var extra = {};
    data.events.forEach(function (ev) {
      ev.rooms.forEach(function (k) { if (!known[k] && !extra[k]) { var lb = roomLabel(ev.roomsRaw) || k; extra[k] = { key: k, label: lb, title: lb + ' (absente de data.json)' }; } });
    });
    var extraList = Object.keys(extra).map(function (k) { return extra[k]; }).sort(sortRooms);
    var roomList = base.concat(extraList).sort(sortRooms);   // tri global : chaque bâtiment reste groupé (salles hors data.json incluses)

    if (data.title) $out.appendChild(el('p', 'edt-sub', data.title));

    var byDay = {};
    data.events.forEach(function (ev) { (byDay[ev.day] = byDay[ev.day] || []).push(ev); });
    var days = Object.keys(byDay).sort(function (a, b) {
      var ia = DAYS.indexOf(a), ib = DAYS.indexOf(b);
      return (ia < 0 ? 99 : ia) - (ib < 0 ? 99 : ib);
    });

    var usedTotal = {};
    lastState = { days: [], roomList: roomList, title: data.title };
    days.forEach(function (d) {
      var weeks = [];
      byDay[d].forEach(function (ev) { if (ev.weeks && weeks.indexOf(ev.weeks) < 0) weeks.push(ev.weeks); });
      lastState.days.push({ day: d, events: byDay[d], weeks: weeks });
      var r = renderDay(d, byDay[d], roomList, weeks);
      $out.appendChild(r.node);
      byDay[d].forEach(function (ev) { ev.rooms.forEach(function (k) { usedTotal[k] = true; }); });
    });

    var msg = data.events.length + ' créneaux · ' + Object.keys(usedTotal).length + '/' + roomList.length + ' salles occupées';
    if (data.skipped) msg += ' · ' + data.skipped + ' ligne(s) Citadelle ignorée(s)';
    if (extraList.length) msg += ' · ' + extraList.length + ' salle(s) hors data.json : ' + extraList.map(function (r) { return r.key; }).join(', ');
    if (!rooms) msg += ' · data.json non chargé (salles déduites du CSV)';
    $status.textContent = csv.name + ' – ' + msg;
    $print.disabled = false;
  }

  /* ---------- Impression (A4 paysage) ---------- */

  // Construit le contenu à imprimer dans l'ordre de PRINT_PLAN (une section = nouvelle page).
  function buildPrint() {
    $print_out.textContent = '';
    if (!lastState) return;
    PRINT_PLAN.forEach(function (p) {
      var name = p[0], copies = p[1];
      var list = name === 'Global' ? lastState.roomList
        : lastState.roomList.filter(function (r) { return buildingOf(r.key) === name; });
      if (!list.length) return;
      var prefix = 'Citadelle – ' + (name === 'Global' ? 'Global' : 'Bâtiment ' + name);
      for (var c = 0; c < copies; c++) {
        lastState.days.forEach(function (d) {
          var r = renderDay(d.day, d.events, list, d.weeks, prefix);
          r.node.classList.add('edt-page');
          $print_out.appendChild(r.node);
        });
      }
    });
  }

  window.addEventListener('beforeprint', buildPrint);
  window.addEventListener('afterprint', function () { $print_out.textContent = ''; });

  /* ---------- Chargement des salles (data.json) ---------- */

  function setRooms(arr) {
    rooms = arr.filter(function (x) { return /^CITA\b/i.test(x.code || ''); }).map(function (x) {
      var key = roomKey(x.code);
      return key ? { key: key, label: (x.nom || key), title: x.nom + (x.capacite ? ' – ' + x.capacite + ' places' : ''), code: x.code } : null;
    }).filter(Boolean).sort(sortRooms);
    $jsonLabel.hidden = true;
  }

  function loadRoomsFetch() {
    return fetch('data.json', { cache: 'no-cache' })
      .then(function (r) { if (!r.ok) throw new Error(r.status); return r.json(); })
      .then(setRooms)
      .catch(function () {
        rooms = null;
        $jsonLabel.hidden = false;      // ex. page ouverte en local : chargement manuel possible
        $status.textContent = "data.json introuvable : chargez-le manuellement ou servez la page via un serveur web.";
      });
  }

  /* ---------- Événements ---------- */

  function safeRender() {
    try { render(lastCsv); }
    catch (err) { $out.textContent = ''; $print.disabled = true; $status.textContent = 'Erreur : ' + err.message; }
  }

  $file.addEventListener('change', function () {
    var f = $file.files[0];
    if (!f) return;
    $status.textContent = 'Lecture de ' + f.name + '…';
    f.arrayBuffer().then(function (buf) {
      lastCsv = { name: f.name, rows: parseCSV(decode(buf)) };
      return roomsReady.then(safeRender);
    });
    $file.value = '';
  });

  $json.addEventListener('change', function () {
    var f = $json.files[0];
    if (!f) return;
    f.text().then(function (t) {
      setRooms(JSON.parse(t));
      if (lastCsv) safeRender(); else $status.textContent = 'data.json chargé (' + rooms.length + ' salles Citadelle). Chargez le CSV.';
    }).catch(function () { $status.textContent = 'data.json invalide.'; });
    $json.value = '';
  });

  $print.addEventListener('click', function () {
    var old = document.title;
    document.title = 'Planning_Citadelle';         // nom proposé pour le fichier PDF
    window.print();
    document.title = old;
  });

  var roomsReady = loadRoomsFetch().then(function () {
    if (rooms) $status.textContent = 'Aucun fichier chargé (' + rooms.length + ' salles Citadelle connues).';
  });
})();