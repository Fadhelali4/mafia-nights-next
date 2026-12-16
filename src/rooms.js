// إدارة الغرف والجلسات — وحدة التنفيذ الثانية
// حالة مصفاة لكل لاعب: لا تخرج أسرار غيره أصلًا.
import { randomBytes, createHash } from 'node:crypto';

const CODE_CHARS = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
export const MIN_PLAYERS = 4;
export const MAX_PLAYERS = 16;
export const REQUIRED_PLAYERS = MAX_PLAYERS;

export function newRoomCode(rng = Math.random) {
  return Array.from({ length: 6 }, () => CODE_CHARS[Math.floor(rng() * CODE_CHARS.length)]).join('');
}

const hashToken = (t) => createHash('sha256').update(t).digest('hex');

export class RoomStore {
  constructor() { this.rooms = new Map(); }

  createRoom(hostName) {
    let code = newRoomCode();
    while (this.rooms.has(code)) code = newRoomCode();
    const room = { code, status: 'lobby', players: [], hostId: null, createdAt: Date.now() };
    this.rooms.set(code, room);
    const host = this.#addPlayer(room, hostName);
    room.hostId = host.id;
    return { room, player: host };
  }

  joinRoom(code, name) {
    if (!name?.trim()) throw new Error('اكتب اسمك أولًا');
    const room = this.rooms.get(code?.toUpperCase());
    if (!room) throw new Error('الغرفة غير موجودة');
    if (room.status === 'closed') throw new Error('الغرفة مغلقة');
    if (room.status !== 'lobby') throw new Error('المباراة بدأت، لا يمكن الانضمام');
    if (room.players.length >= MAX_PLAYERS) throw new Error('الغرفة ممتلئة');
    if (room.players.some(p => p.name === name)) throw new Error('الاسم مستخدم في هذه الغرفة');
    return { room, player: this.#addPlayer(room, name) };
  }

  #addPlayer(room, name) {
    const token = randomBytes(32).toString('hex');
    const player = {
      id: randomBytes(8).toString('hex'), name,
      joinOrder: room.players.length, connected: true,
      tokenHash: hashToken(token),
    };
    room.players.push(player);
    return { ...player, token };
  }

  // عودة بجلسة آمنة: لاعب نفسه دون تكرار، وغرفة مغلقة لا تُحيى.
  reconnect(code, token) {
    const room = this.rooms.get(code?.toUpperCase());
    if (!room || room.status === 'closed') throw new Error('الغرفة مغلقة أو غير موجودة');
    const player = room.players.find(p => p.tokenHash === hashToken(token ?? ''));
    if (!player) throw new Error('جلسة غير صالحة');
    player.connected = true;
    return { room, player };
  }

  setConnected(code, playerId, connected) {
    const room = this.rooms.get(code);
    const player = room?.players.find(p => p.id === playerId);
    if (player) player.connected = connected;
    return room;
  }

  // انتقال الإدارة: أقدم لاعب متصل بترتيب الانضمام.
  transferHost(code) {
    const room = this.rooms.get(code);
    if (!room) return null;
    const next = [...room.players].sort((a, b) => a.joinOrder - b.joinOrder).find(p => p.connected);
    if (next) room.hostId = next.id;
    return room.hostId;
  }

  leaveRoom(code, playerId) {
    const room = this.rooms.get(code);
    if (!room || room.status !== 'lobby') return null;
    room.players = room.players.filter(p => p.id !== playerId);
    if (room.players.length === 0) { this.closeRoom(code); return room; }
    if (room.hostId === playerId) this.transferHost(code);
    return room;
  }

  closeRoom(code) {
    const room = this.rooms.get(code);
    if (!room) return false;
    room.status = 'closed';
    room.players = [];
    room.hostId = null;
    return true;
  }

  canStart(code, playerId) {
    const room = this.rooms.get(code);
    return !!room && room.status === 'lobby'
      && room.hostId === playerId
      && room.players.length >= MIN_PLAYERS;
  }
}

// الحالة التي تصل لاعبًا بعينه: أسماء واتصال ومضيف وعدد فقط، بلا أدوار ولا رموز جلسات.
export function publicState(room, forPlayerId) {
  return {
    code: room.code,
    status: room.status,
    minPlayers: MIN_PLAYERS, maxPlayers: MAX_PLAYERS, selectedRoles: room.selectedRoles ?? null,
    hostId: room.hostId,
    you: forPlayerId,
    players: room.players.map(p => ({
      id: p.id, name: p.name, connected: p.connected, away: !!p.away, isHost: p.id === room.hostId,
    })),
  };
}
