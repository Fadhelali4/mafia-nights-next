// خادم لحظي: غرف وردهة ومباراة بمؤقتات خادمية وحالة مصفاة لكل لاعب
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { Server } from 'socket.io';
import { RoomStore, publicState } from './rooms.js';
import { Match } from './match.js';
import { PHASE_DURATIONS, ROLE_DISTRIBUTION, ROLES, isMafia } from './engine.js';

const PHASE_SECONDS = {
  roleReveal: 10, mafiaNight: PHASE_DURATIONS.mafiaNight,
  doctorNight: PHASE_DURATIONS.doctorNight, policeNight: 30, lawyerNight: 30, sniperNight: PHASE_DURATIONS.sniperNight,
  nightResult: 8, discussion: PHASE_DURATIONS.discussionPerPlayer,
  voting: PHASE_DURATIONS.voting, rescuer: PHASE_DURATIONS.rescuer,
};

export function createGameServer(store = new RoomStore(), { phaseScale = 1 } = {}) {
  const http = createServer(async (req, res) => {
    req.url = new URL(req.url, 'http://localhost').pathname; // رابط الدعوة ?room=CODE يجب أن يفتح الصفحة
    if (req.url === '/health') { res.end(JSON.stringify({ ok: true })); return; }
    if (req.url === '/' || req.url === '/index.html') {
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      res.end(await readFile(new URL('../public/index.html', import.meta.url)));
      return;
    }
    if (req.url === '/logo.jpg') {
      try { res.setHeader('Content-Type','image/jpeg'); res.setHeader('Cache-Control','public, max-age=86400');
        res.end(await readFile(new URL('../public/logo.jpg', import.meta.url))); return; }
      catch { res.statusCode = 404; res.end('not found'); return; }
    }
    const card = req.url.match(/^\/cards\/([a-z_]+)\.jpg$/);
    if (card) {
      try {
        res.setHeader('Content-Type', 'image/jpeg');
        res.setHeader('Cache-Control', 'public, max-age=86400');
        res.end(await readFile(new URL(`../public/cards/${card[1]}.jpg`, import.meta.url)));
        return;
      } catch { res.statusCode = 404; res.end('not found'); return; }
    }
    res.statusCode = 404; res.end('not found');
  });
  const io = new Server(http, { cors: { origin: true } });
  const matches = new Map(); // code -> {match, timer, deadline}
  const results = []; // نتائج محفوظة قبل أي إنهاء غرفة

  const broadcastLobby = (room) => {
    for (const p of room.players) io.to(`player:${p.id}`).emit('state', publicState(room, p.id));
  };
  const broadcastMatch = (code) => {
    const entry = matches.get(code);
    if (!entry) return;
    for (const id of entry.match.players.keys()) {
      const state = entry.match.stateFor(id);
      const roomNow = store.rooms.get(code);
      if (roomNow) state.players = state.players.map(p => ({ ...p, away: !!roomNow.players.find(rp => rp.id === p.id)?.away }));
      state.deadline = entry.deadline;
      if (entry.match.phase === 'finished') state.reveal = entry.match.finalReveal();
      io.to(`player:${id}`).emit('matchState', state);
    }
  };
  const armTimer = (code, seconds) => {
    const entry = matches.get(code);
    clearTimeout(entry.timer);
    entry.deadline = Date.now() + seconds * 1000;
    if (entry.match.phase !== 'finished') {
      entry.timer = setTimeout(() => {
        // النقاش: انتهاء الوقت ينتقل للمتحدث التالي، لا للتصويت مباشرة.
        if (entry.match.phase === 'discussion') entry.match.nextSpeaker();
        else entry.match.advance();
        schedule(code); broadcastMatch(code);
      }, seconds * 1000);
    }
  };
  const schedule = (code) => {
    const entry = matches.get(code);
    armTimer(code, (PHASE_SECONDS[entry.match.phase] ?? 10) * phaseScale);
    broadcastMatch(code);
  };
  const newMatch = (room) => new Match(room.players.map(p => p.id),
    { names: Object.fromEntries(room.players.map(p => [p.id, p.name])),
      roles: room.selectedRoles?.length === room.players.length ? room.selectedRoles : null });

  io.on('connection', (socket) => {
    const fail = (e) => socket.emit('error', { message: e.message });
    const enter = ({ room, player }) => {
      socket.data.code = room.code;
      socket.data.playerId = player.id;
      socket.join(`player:${player.id}`);
      socket.emit('joined', { code: room.code, playerId: player.id, token: player.token ?? null });
      broadcastLobby(room);
      if (matches.has(room.code)) broadcastMatch(room.code);
    };
    const myMatch = () => {
      const entry = matches.get(socket.data.code);
      if (!entry) throw new Error('لا مباراة جارية');
      return entry.match;
    };

    socket.on('createRoom', ({ name } = {}) => {
      try { enter(store.createRoom(String(name ?? '').trim() || 'المضيف')); } catch (e) { fail(e); }
    });
    socket.on('joinRoom', ({ code, name } = {}) => {
      try { enter(store.joinRoom(code, String(name ?? '').trim())); } catch (e) { fail(e); }
    });
    socket.on('reconnectRoom', ({ code, token } = {}) => {
      try { enter(store.reconnect(code, token)); } catch (e) { fail(e); }
    });
    socket.on('leaveRoom', () => {
      try {
        const { code, playerId } = socket.data;
        if (!code) return;
        const room = store.leaveRoom(code, playerId);
        socket.leave(code);
        socket.data.code = null; socket.data.playerId = null;
        socket.emit('leftRoom');
        if (room && room.status === 'lobby') broadcastLobby(room);
      } catch (e) { fail(e); }
    });
    socket.on('startMatch', () => {
      try {
        const { code, playerId } = socket.data;
        if (!store.canStart(code, playerId)) throw new Error('لا يمكن بدء المباراة بعد');
        const room = store.rooms.get(code);
        if (room.selectedRoles && room.selectedRoles.length !== room.players.length)
          throw new Error('عدّل اختيار الشخصيات ليناسب عدد اللاعبين الحالي ثم احفظه');
        room.status = 'playing';
        matches.set(code, { match: newMatch(room), timer: null, deadline: null });
        schedule(code);
      } catch (e) { fail(e); }
    });
    socket.on('setRoles', ({ roles } = {}) => {
      try {
        const room = store.rooms.get(socket.data.code);
        if (!room || room.hostId !== socket.data.playerId) throw new Error('المضيف وحده يختار الأدوار');
        if (!Array.isArray(roles) || roles.length < 4 || roles.length > 16) throw new Error('عدد الأدوار بين 4 و16');
        const valid = new Set(Object.values(ROLES));
        if (roles.some(r => !valid.has(r))) throw new Error('دور غير معروف');
        if (roles.filter(r => r === ROLES.MAFIA_BOSS).length !== 1) throw new Error('زعيم مافيا واحد بالضبط');
        const mafia = roles.filter(isMafia).length;
        if (mafia >= roles.length / 2 && roles.length > 4) throw new Error('المافيا يجب أن تكون أقل من النصف');
        room.selectedRoles = roles;
        broadcastLobby(room);
      } catch (e) { fail(e); }
    });
    socket.on('nightAction', ({ targetId } = {}) => {
      try {
        const match = myMatch(); const id = socket.data.playerId;
        if (match.phase === 'mafiaNight') match.mafiaChoose(id, targetId);
        else if (match.phase === 'doctorNight') match.doctorProtect(id, targetId);
        else if (match.phase === 'policeNight') match.policeInvestigate(id, targetId);
        else if (match.phase === 'lawyerNight') match.lawyerProtect(id, targetId);
        else if (match.phase === 'sniperNight') match.sniperShoot(id, targetId);
        else throw new Error('لا إجراء ليلي الآن');
        broadcastMatch(socket.data.code);
      } catch (e) { fail(e); }
    });
    socket.on('informantAsk', () => { try { const r = myMatch().informantAsk(socket.data.playerId); socket.emit('informantResult', r); broadcastMatch(socket.data.code); } catch (e) { fail(e); } });
    socket.on('silencerSilence', ({ targetId } = {}) => { try { myMatch().silencerSilence(socket.data.playerId, targetId); broadcastMatch(socket.data.code); } catch (e) { fail(e); } });
    socket.on('skipSpeaking', () => {
      try { myMatch().skipSpeaking(socket.data.playerId); schedule(socket.data.code); } catch (e) { fail(e); }
    });
    socket.on('interrupt', () => {
      try {
        const { duration } = myMatch().interrupt(socket.data.playerId);
        const entry = matches.get(socket.data.code);
        const remaining = Math.max(0, (entry.deadline - Date.now()) / 1000);
        armTimer(socket.data.code, remaining + duration * phaseScale);
        broadcastMatch(socket.data.code);
      } catch (e) { fail(e); }
    });
    socket.on('vote', ({ targetId } = {}) => {
      try { myMatch().vote(socket.data.playerId, targetId ?? null); broadcastMatch(socket.data.code); } catch (e) { fail(e); }
    });
    socket.on('rescuerDecide', ({ useCard } = {}) => {
      try { myMatch().rescuerDecide(socket.data.playerId, !!useCard); schedule(socket.data.code); } catch (e) { fail(e); }
    });
    socket.on('rematch', () => {
      try {
        const { code, playerId } = socket.data;
        const room = store.rooms.get(code);
        const entry = matches.get(code);
        if (!room || room.hostId !== playerId) throw new Error('المضيف وحده يبدأ مباراة جديدة');
        if (!entry || entry.match.phase !== 'finished') throw new Error('المباراة لم تنته بعد');
        results.push({ code, winner: entry.match.winner, reveal: entry.match.finalReveal(), at: Date.now() });
        matches.set(code, { match: newMatch(room), timer: null, deadline: null });
        schedule(code);
      } catch (e) { fail(e); }
    });
    socket.on('endRoom', () => {
      try {
        const { code, playerId } = socket.data;
        const room = store.rooms.get(code);
        if (!room || room.hostId !== playerId) throw new Error('المضيف وحده ينهي الغرفة');
        const entry = matches.get(code);
        if (entry?.match.phase === 'finished') {
          results.push({ code, winner: entry.match.winner, reveal: entry.match.finalReveal(), at: Date.now() });
        }
        if (entry) clearTimeout(entry.timer);
        matches.delete(code);
        for (const p of room.players) io.to(`player:${p.id}`).emit('roomClosed', { code });
        store.closeRoom(code);
      } catch (e) { fail(e); }
    });
    socket.on('presence', ({ away } = {}) => {
      const { code, playerId } = socket.data;
      if (!code) return;
      const room = store.rooms.get(code);
      const player = room?.players.find(p => p.id === playerId);
      if (!room || !player || player.away === !!away) return;
      player.away = !!away;
      broadcastLobby(room);
      // تنبيه للمضيف فور خروج لاعب من الصفحة أو عودته، منعًا للغش.
      io.to(`player:${room.hostId}`).emit('presenceAlert', { name: player.name, away: player.away });
      broadcastMatch(code);
    });
    socket.on('disconnect', () => {
      const { code, playerId } = socket.data;
      if (!code) return;
      const room = store.setConnected(code, playerId, false);
      if (room) broadcastLobby(room);
      if (room && room.hostId === playerId) {
        const t = setTimeout(() => {
          const r2 = store.rooms.get(code);
          const host = r2?.players.find(p => p.id === playerId);
          if (r2 && r2.hostId === playerId && host && !host.connected) {
            store.transferHost(code); broadcastLobby(r2);
          }
        }, 120000);
        t.unref?.();
      }
    });
  });

  return { http, io, store, matches, results };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const port = process.env.PORT ?? 3000;
  createGameServer().http.listen(port, () => console.log(`MAFIA NIGHTS server on :${port}`));
}
