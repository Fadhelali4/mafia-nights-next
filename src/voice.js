// صلاحيات الصوت وتوكنات LiveKit — وحدة التنفيذ الخامسة
// الكتم حقيقي بصلاحية نشر في التوكن، لا مجرد زر في الواجهة.
import { createHmac } from 'node:crypto';
import { isMafia } from './engine.js';

// من ينشر صوته الآن؟ متحدث واحد في النقاش، والمافيا وحدها في قناتها ليلًا.
export function voicePermissions(match, playerId) {
  const me = match.players.get(playerId);
  if (!me?.alive) return { general: { subscribe: true, publish: false }, mafia: null };
  const isSpeaker = match.phase === 'discussion' && match.currentSpeaker === playerId;
  const mafiaNight = match.phase === 'mafiaNight' && isMafia(me.role);
  return {
    general: { subscribe: true, publish: isSpeaker },
    mafia: mafiaNight ? { subscribe: true, publish: true } : null,
  };
}

const b64url = (obj) => Buffer.from(JSON.stringify(obj)).toString('base64url');

// توكن LiveKit قصير العمر بصلاحية قناة واحدة؛ المفاتيح من البيئة لا من الكود.
export function livekitToken({ apiKey, apiSecret, room, identity, publish, subscribe = true, ttlSeconds = 600 }) {
  if (!apiKey || !apiSecret) throw new Error('مفاتيح LiveKit غير مهيأة في البيئة');
  const now = Math.floor(Date.now() / 1000);
  const header = b64url({ alg: 'HS256', typ: 'JWT' });
  const payload = b64url({
    iss: apiKey, sub: identity, nbf: now, exp: now + ttlSeconds,
    video: { room, roomJoin: true, canPublish: publish, canSubscribe: subscribe },
  });
  const signature = createHmac('sha256', apiSecret).update(`${header}.${payload}`).digest('base64url');
  return `${header}.${payload}.${signature}`;
}

export function voiceTokens(match, roomCode, playerId, env = process.env) {
  const perms = voicePermissions(match, playerId);
  const tokens = {
    general: livekitToken({
      apiKey: env.LIVEKIT_API_KEY, apiSecret: env.LIVEKIT_API_SECRET,
      room: `${roomCode}-general`, identity: playerId, publish: perms.general.publish,
    }),
  };
  if (perms.mafia) {
    tokens.mafia = livekitToken({
      apiKey: env.LIVEKIT_API_KEY, apiSecret: env.LIVEKIT_API_SECRET,
      room: `${roomCode}-mafia`, identity: playerId, publish: true,
    });
  }
  return tokens;
}
