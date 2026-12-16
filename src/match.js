// محرك مباراة بآلة حالات — وحدة التنفيذ الثالثة
// الخادم وحده يحسم؛ كل إجراء يُتحقق من المرحلة والدور والحياة والحدود.
import { ROLES, isMafia, distributeRoles, resolveNight, resolveVote, checkWin, PHASE_DURATIONS } from './engine.js';

export const PHASES = ['roleReveal','mafiaNight','doctorNight','policeNight','lawyerNight','sniperNight','nightResult','discussion','voting','rescuer','finished'];

const TASKS = {
  mafia_boss: ['وجّه النقاش نحو مشتبه به من المواطنين دون أن تفضح نفسك', 'ادعم رأي لاعب بريء علنًا لكسب ثقته'],
  mafia_member: ['اتهم لاعبًا بريئًا بسبب مقنع', 'اصمت عن الدفاع عن زميلك في المافيا هذه الجولة'],
  mafia_lawyer: ['شكك في دليل يهدد أحد أعضاء المافيا', 'اقترح اسمًا بديلًا للتصويت'],
  doctor: ['لاحظ من يتعرض للاتهام دون دليل واحمه ليلًا إن اقتنعت', 'لا تلمّح لدورك مهما اشتد النقاش'],
  police: ['حقق الليلة في أكثر لاعب يثير شكك', 'شارك معلومة دون كشف أنك الشرطي'],
  rescuer: ['راقب التصويت واحتفظ ببطاقتك لمن يستحقها', 'دافع عن لاعب تظنه بريئًا'],
  sniper: ['لا تطلق إلا بيقين شبه تام', 'اجمع الأدلة قبل استخدام طلقتك الوحيدة'],
  informant: ['استخدم سؤالك في اللحظة الحاسمة فقط', 'شارك عدد الخارجين دون كشف مصدرك'],
  silencer: ['أسكت أكثر لاعب يهدد فريقك في الوقت المناسب', 'احتفظ بإسكاتك الثاني للجولة الحاسمة'],
  citizen: ['قدّم سببًا واحدًا واضحًا لشكك', 'استمع لكل متحدث قبل التصويت'],
};
export class Match {
  constructor(playerIds, { rng = Math.random, durations = PHASE_DURATIONS, names = {}, roles = null } = {}) {
    this.names = names;
    const shuffled = roles ? [...roles] : null;
    if (shuffled) for (let i = shuffled.length - 1; i > 0; i--) { const j = Math.floor(rng() * (i + 1)); [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]]; }
    const assigned = shuffled ? new Map(playerIds.map((id,i)=>[id, shuffled[i]])) : distributeRoles(playerIds, rng);
    const rolesMap = assigned;
    this.players = new Map(playerIds.map(id => [id, {
      id, role: rolesMap.get(id), alive: true,
      rescuerCard: rolesMap.get(id) === ROLES.RESCUER,
      sniperShot: rolesMap.get(id) === ROLES.SNIPER,
      lastSelfProtectRound: -1, informantAsks: 2, silencerUses: 2, silencedRound: -1, investigation: null,
    }]));
    this.round = 1;
    this.phase = 'roleReveal';
    this.durations = durations;
    this.night = {};
    this.votes = new Map();
    this.interventionsUsed = new Set();
    this.speakerQueue = [];
    this.currentSpeaker = null;
    this.interruptionsThisTurn = 0;
    this.pendingElimination = null;
    this.announcements = [];
    this.recentAnnouncements = [];
    this.winner = null;
  }

  #alive(id) { return this.players.get(id)?.alive; }
  #announce(text) { this.announcements.push(text); this.recentAnnouncements.push(text); }
  #name(id) { return this.names[id] ?? id; }
  #require(cond, msg) { if (!cond) throw new Error(msg); }

  // الحالة المصفاة للاعب: دوره وحده، ولا أدوار أو مهام أو اختيارات لغيره.
  stateFor(playerId) {
    const me = this.players.get(playerId);
    return {
      phase: this.phase, round: this.round, winner: this.winner,
      yourRole: me?.role ?? null,
      yourAlive: me?.alive ?? false,
      rescuerCard: me?.role === ROLES.RESCUER ? me.rescuerCard : undefined,
      investigation: me?.role === ROLES.POLICE ? me.investigation : undefined,
      informantAsks: me?.role === ROLES.INFORMANT ? me.informantAsks : undefined,
      silencerUses: me?.role === ROLES.SILENCER ? me.silencerUses : undefined,
      silenced: me?.silencedRound === this.round,
      yourTask: me ? TASKS[me.role][(this.round - 1) % TASKS[me.role].length] : undefined,
      sniperShot: me?.role === ROLES.SNIPER ? me.sniperShot : undefined,
      currentSpeaker: this.currentSpeaker,
      players: [...this.players.values()].map(p => ({ id: p.id, alive: p.alive })),
      announcements: this.recentAnnouncements,
      yourVote: this.votes.has(playerId) ? this.votes.get(playerId) : undefined,
      voteCounts: this.phase === 'voting' || this.phase === 'rescuer'
        ? Object.fromEntries(resolveVote(this.players, this.votes).counts) : undefined,
      mafiaTeammates: me && isMafia(me.role)
        ? [...this.players.values()].filter(p => isMafia(p.role)).map(p => p.id) : undefined,
    };
  }

  advance() {
    const next = {
      roleReveal: () => this.#toNight(),
      mafiaNight: () => { this.phase = 'doctorNight'; },
      doctorNight: () => { this.phase = 'policeNight'; },
      policeNight: () => { this.phase = 'lawyerNight'; },
      lawyerNight: () => { this.phase = 'sniperNight'; },
      sniperNight: () => this.#resolveNight(),
      nightResult: () => this.#toDiscussion(),
      discussion: () => { this.phase = 'voting'; this.votes.clear(); },
      voting: () => this.#closeVoting(),
      rescuer: () => this.#applyPendingElimination(),
    }[this.phase];
    if (next) next();
    return this.phase;
  }

  #toNight() {
    this.phase = 'mafiaNight';
    this.night = {};
    this.interventionsUsed.clear();
  }

  #resolveNight() {
    const sniper = [...this.players.values()].find(p => p.role === ROLES.SNIPER);
    const { eliminated, survivedNight } = resolveNight(this.players, {
      ...this.night, sniperId: sniper?.id,
    });
    if (this.night.sniperTarget && sniper) sniper.sniperShot = false;
    for (const id of eliminated) this.players.get(id).alive = false;
    this.recentAnnouncements = [];
    if (survivedNight && eliminated.size === 0) this.#announce('نجا لاعب الليلة');
    if (!survivedNight && eliminated.size === 0) this.#announce('مرت الليلة بسلام');
    for (const id of eliminated) this.#announce(`استُبعد لاعب: ${this.#name(id)}`);
    this.phase = 'nightResult';
    this.#checkWin();
  }

  #toDiscussion() {
    if (this.winner) return;
    this.phase = 'discussion';
    this.speakerQueue = [...this.players.values()].filter(p => p.alive && p.silencedRound !== this.round).map(p => p.id);
    this.currentSpeaker = this.speakerQueue.shift() ?? null;
    this.interruptionsThisTurn = 0;
  }

  #closeVoting() {
    this.recentAnnouncements = [];
    const { eliminatedId } = resolveVote(this.players, this.votes);
    this.pendingElimination = eliminatedId;
    const rescuer = [...this.players.values()].find(p => p.role === ROLES.RESCUER && p.alive && p.rescuerCard);
    if (eliminatedId && rescuer) { this.phase = 'rescuer'; return; }
    this.#applyPendingElimination();
  }

  #applyPendingElimination() {
    if (this.pendingElimination) {
      this.players.get(this.pendingElimination).alive = false;
      this.#announce(`استُبعد لاعب: ${this.#name(this.pendingElimination)}`);
      this.pendingElimination = null;
    }
    if (this.#checkWin()) return;
    this.round++;
    this.#toNight();
  }

  #checkWin() {
    const anyEliminated = [...this.players.values()].some(p => !p.alive);
    this.winner = anyEliminated ? checkWin(this.players) : null;
    if (this.winner) this.phase = 'finished';
    return this.winner;
  }

  // --- إجراءات اللاعبين ---
  mafiaChoose(playerId, targetId) {
    this.#require(this.phase === 'mafiaNight', 'ليست مرحلة المافيا');
    const me = this.players.get(playerId);
    this.#require(me?.alive && isMafia(me.role), 'غير مصرح');
    this.#require(this.#alive(targetId) && !isMafia(this.players.get(targetId).role), 'هدف غير صالح');
    // الزعيم يحسم عند الاختلاف؛ اختيار العضو لا يلغي اختيار الزعيم.
    if (me.role === ROLES.MAFIA_BOSS || !this.night.mafiaTarget || this.night.mafiaChosenBy !== 'boss') {
      this.night.mafiaTarget = targetId;
      this.night.mafiaChosenBy = me.role === ROLES.MAFIA_BOSS ? 'boss' : 'member';
    }
  }

  doctorProtect(playerId, targetId) {
    this.#require(this.phase === 'doctorNight', 'ليست مرحلة الطبيب');
    const me = this.players.get(playerId);
    this.#require(me?.alive && me.role === ROLES.DOCTOR, 'غير مصرح');
    this.#require(this.#alive(targetId), 'هدف غير صالح');
    if (targetId === playerId) {
      this.#require(me.lastSelfProtectRound !== this.round - 1, 'لا حماية نفس ليلتين متتاليتين');
      me.lastSelfProtectRound = this.round;
    }
    this.night.doctorProtect = targetId;
  }

  sniperShoot(playerId, targetId) {
    this.#require(this.phase === 'sniperNight', 'القناص يطلق ليلًا فقط');
    const me = this.players.get(playerId);
    this.#require(me?.alive && me.role === ROLES.SNIPER && me.sniperShot, 'غير مصرح أو استُهلكت الطلقة');
    this.#require(targetId !== playerId && this.#alive(targetId), 'هدف غير صالح');
    this.night.sniperTarget = targetId;
  }

  skipSpeaking(playerId) {
    this.#require(this.phase === 'discussion' && this.currentSpeaker === playerId, 'ليس دورك في التحدث');
    this.nextSpeaker();
  }

  // انتهاء وقت المتحدث أو تخطيه: التالي في الطابور، والتصويت بعد آخر متحدث فقط.
  nextSpeaker() {
    this.#require(this.phase === 'discussion', 'ليست مرحلة النقاش');
    this.currentSpeaker = this.speakerQueue.shift() ?? null;
    this.interruptionsThisTurn = 0;
    if (!this.currentSpeaker) this.advance();
    return this.currentSpeaker;
  }

  interrupt(playerId) {
    this.#require(this.phase === 'discussion', 'ليست مرحلة النقاش');
    this.#require(this.#alive(playerId) && playerId !== this.currentSpeaker && this.players.get(playerId).silencedRound !== this.round, 'غير مصرح بالمقاطعة');
    this.#require(!this.interventionsUsed.has(playerId), 'استخدمت مداخلتك في هذه الجولة');
    this.#require(this.interruptionsThisTurn < 2, 'بلغ هذا المتحدث حد مقاطعتين');
    this.interventionsUsed.add(playerId);
    this.interruptionsThisTurn++;
    return { duration: this.durations.interruption, speakerTimerPaused: true };
  }

  vote(playerId, targetId) {
    this.#require(this.phase === 'voting', 'ليست مرحلة التصويت');
    this.#require(this.#alive(playerId) && this.players.get(playerId).silencedRound !== this.round, 'المستبعد أو المسكوت لا يصوت');
    this.#require(targetId === null || (targetId !== playerId && this.#alive(targetId)), 'تصويت غير صالح');
    this.votes.set(playerId, targetId); // تغيير مسموح قبل الإغلاق، صوت واحد لكل لاعب
  }

  rescuerDecide(playerId, useCard) {
    this.#require(this.phase === 'rescuer', 'ليست مرحلة المنقذ');
    const me = this.players.get(playerId);
    this.#require(me?.alive && me.role === ROLES.RESCUER && me.rescuerCard, 'غير مصرح أو استُهلكت البطاقة');
    if (useCard) {
      me.rescuerCard = false;
      this.#announce(`أُنقذ لاعب: ${this.#name(this.pendingElimination)}`);
      this.pendingElimination = null;
    }
    this.#applyPendingElimination();
  }

  policeInvestigate(playerId, targetId) {
    this.#require(this.phase === 'policeNight', 'ليست مرحلة الشرطي');
    const me = this.players.get(playerId);
    this.#require(me?.alive && me.role === ROLES.POLICE, 'غير مصرح');
    this.#require(this.#alive(targetId) && targetId !== playerId, 'هدف غير صالح');
    const role = this.players.get(targetId).role;
    // زعيم المافيا لا يكشفه الشرطي مطلقًا كما في بطاقته
    me.investigation = { targetId, isMafia: role !== ROLES.MAFIA_BOSS && isMafia(role) };
    return me.investigation;
  }

  lawyerProtect(playerId, targetId) {
    this.#require(this.phase === 'lawyerNight', 'ليست مرحلة محامي المافيا');
    const me = this.players.get(playerId);
    this.#require(me?.alive && me.role === ROLES.MAFIA_LAWYER, 'غير مصرح');
    this.#require(this.#alive(targetId) && isMafia(this.players.get(targetId).role), 'الحماية لأعضاء المافيا فقط');
    this.night.lawyerProtect = targetId;
  }

  informantAsk(playerId) {
    const me = this.players.get(playerId);
    this.#require(me?.alive && me.role === ROLES.INFORMANT && me.informantAsks > 0, 'غير مصرح أو انتهت أسئلتك');
    me.informantAsks--;
    let mafiaOut = 0, citizensOut = 0;
    for (const p of this.players.values()) if (!p.alive) (isMafia(p.role) ? mafiaOut++ : citizensOut++);
    return { mafiaOut, citizensOut, asksLeft: me.informantAsks };
  }

  silencerSilence(playerId, targetId) {
    this.#require(this.phase === 'discussion' || this.phase === 'nightResult', 'الإسكات قبل النقاش');
    const me = this.players.get(playerId);
    this.#require(me?.alive && me.role === ROLES.SILENCER && me.silencerUses > 0, 'غير مصرح أو انتهت مراتك');
    this.#require(this.#alive(targetId) && targetId !== playerId, 'هدف غير صالح');
    me.silencerUses--;
    this.players.get(targetId).silencedRound = this.round;
    this.speakerQueue = this.speakerQueue.filter(id => id !== targetId);
    if (this.currentSpeaker === targetId) this.currentSpeaker = this.speakerQueue.shift() ?? null;
  }

  // كشف الأدوار عند النهاية فقط
  finalReveal() {
    this.#require(this.phase === 'finished', 'لا كشف قبل نهاية المباراة');
    return [...this.players.values()].map(p => ({ id: p.id, role: p.role, alive: p.alive }));
  }
}
