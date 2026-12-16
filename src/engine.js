// MAFIA NIGHTS — محرك قواعد نقي (وحدة التنفيذ الأولى)
// كل القرارات هنا خادمية؛ الواجهة لا تحسم شيئًا.

export const ROLES = {
  MAFIA_BOSS: 'mafia_boss',
  MAFIA_MEMBER: 'mafia_member',
  DOCTOR: 'doctor',
  RESCUER: 'rescuer',
  SNIPER: 'sniper',
  CITIZEN: 'citizen',
  POLICE: 'police',
  MAFIA_LAWYER: 'mafia_lawyer',
  INFORMANT: 'informant',
  SILENCER: 'silencer',
};

export const isMafia = (role) =>
  role === ROLES.MAFIA_BOSS || role === ROLES.MAFIA_MEMBER || role === ROLES.MAFIA_LAWYER;

// توزيع الأدوار من 4 إلى 16 لاعبًا كما طلب فاضل، بالأدوار العشرة في بطاقاته.
const R = ROLES;
export const ROLE_DISTRIBUTION = {
  4: [R.MAFIA_BOSS, R.MAFIA_LAWYER, R.DOCTOR, R.POLICE],
  5: [R.MAFIA_BOSS, R.MAFIA_LAWYER, R.DOCTOR, R.POLICE, R.RESCUER],
  6: [R.MAFIA_BOSS, R.MAFIA_LAWYER, R.DOCTOR, R.POLICE, R.RESCUER, R.SNIPER],
  7: [R.MAFIA_BOSS, R.MAFIA_LAWYER, R.DOCTOR, R.POLICE, R.RESCUER, R.SNIPER, R.INFORMANT],
  8: [R.MAFIA_BOSS, R.MAFIA_LAWYER, R.DOCTOR, R.POLICE, R.RESCUER, R.SNIPER, R.INFORMANT, R.SILENCER],
  9: [R.MAFIA_BOSS, R.MAFIA_LAWYER, R.DOCTOR, R.POLICE, R.RESCUER, R.SNIPER, R.INFORMANT, R.SILENCER, R.MAFIA_MEMBER],
  10: [R.MAFIA_BOSS, R.MAFIA_LAWYER, R.DOCTOR, R.POLICE, R.RESCUER, R.SNIPER, R.INFORMANT, R.SILENCER, R.MAFIA_MEMBER, R.CITIZEN],
  11: [R.MAFIA_BOSS, R.MAFIA_LAWYER, R.DOCTOR, R.POLICE, R.RESCUER, R.SNIPER, R.INFORMANT, R.SILENCER, R.MAFIA_MEMBER, R.CITIZEN, R.CITIZEN],
  12: [R.MAFIA_BOSS, R.MAFIA_LAWYER, R.DOCTOR, R.POLICE, R.RESCUER, R.SNIPER, R.INFORMANT, R.SILENCER, R.MAFIA_MEMBER, R.CITIZEN, R.CITIZEN, R.CITIZEN],
  13: [R.MAFIA_BOSS, R.MAFIA_LAWYER, R.DOCTOR, R.POLICE, R.RESCUER, R.SNIPER, R.INFORMANT, R.SILENCER, R.MAFIA_MEMBER, R.MAFIA_MEMBER, R.CITIZEN, R.CITIZEN, R.CITIZEN],
  14: [R.MAFIA_BOSS, R.MAFIA_LAWYER, R.DOCTOR, R.POLICE, R.RESCUER, R.SNIPER, R.INFORMANT, R.SILENCER, R.MAFIA_MEMBER, R.MAFIA_MEMBER, R.CITIZEN, R.CITIZEN, R.CITIZEN, R.CITIZEN],
  15: [R.MAFIA_BOSS, R.MAFIA_LAWYER, R.DOCTOR, R.POLICE, R.RESCUER, R.SNIPER, R.INFORMANT, R.SILENCER, R.MAFIA_MEMBER, R.MAFIA_MEMBER, R.CITIZEN, R.CITIZEN, R.CITIZEN, R.CITIZEN, R.CITIZEN],
  16: [R.MAFIA_BOSS, R.MAFIA_LAWYER, R.DOCTOR, R.POLICE, R.RESCUER, R.SNIPER, R.INFORMANT, R.SILENCER, R.MAFIA_MEMBER, R.MAFIA_MEMBER, R.CITIZEN, R.CITIZEN, R.CITIZEN, R.CITIZEN, R.CITIZEN, R.CITIZEN],
};

// مدد المراحل المعتمدة بالثواني، قابلة للإعداد.
export const PHASE_DURATIONS = {
  mafiaNight: 60,
  doctorNight: 30,
  sniperNight: 30,
  discussionPerPlayer: 90,
  interruption: 20,
  voting: 60,
  rescuer: 30,
  hostGrace: 120,
};

export function distributeRoles(playerIds, rng = Math.random) {
  const roles = ROLE_DISTRIBUTION[playerIds.length];
  if (!roles) throw new Error(`عدد لاعبين غير معتمد: ${playerIds.length}`);
  const shuffled = [...roles];
  for (let i = shuffled.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]];
  }
  return new Map(playerIds.map((id, i) => [id, shuffled[i]]));
}

// حسم الليل: حماية الطبيب تصد هجوم المافيا فقط، وطلقة القناص مستقلة
// وتُحتسب حتى لو قُتل القناص. كل من ليس مافيا في حكم المواطن أمام الطلقة:
// ينجو المستهدف ويُستبعد القناص وحده.
// players: Map<id, {role, alive}> — يعيد {eliminated:Set, survivedNight:boolean}
export function resolveNight(players, { mafiaTarget = null, doctorProtect = null, sniperTarget = null, sniperId = null, lawyerProtect = null } = {}) {
  const eliminated = new Set();
  let survivedNight = false;

  if (mafiaTarget && players.get(mafiaTarget)?.alive) {
    if (doctorProtect === mafiaTarget) survivedNight = true;
    else eliminated.add(mafiaTarget);
  }

  if (sniperTarget && sniperId && players.get(sniperTarget)?.alive) {
    const targetRole = players.get(sniperTarget).role;
    if (isMafia(targetRole) && lawyerProtect !== sniperTarget) eliminated.add(sniperTarget);
    else if (isMafia(targetRole)) survivedNight = true; // محامي المافيا صدّ الطلقة
    else eliminated.add(sniperId); // أخطأ: يُستبعد القناص وينجو المستهدف
  }

  return { eliminated, survivedNight };
}

// التصويت: لا تصويت على النفس، امتناع مسموح، تعادل بلا استبعاد.
// votes: Map<voterId, targetId|null> — يعيد {eliminatedId|null, counts:Map}
export function resolveVote(players, votes) {
  const counts = new Map();
  for (const [voter, target] of votes) {
    if (!players.get(voter)?.alive) continue;
    if (!target || target === voter) continue;
    if (!players.get(target)?.alive) continue;
    counts.set(target, (counts.get(target) ?? 0) + 1);
  }
  let top = null;
  let topCount = 0;
  let tied = false;
  for (const [target, count] of counts) {
    if (count > topCount) { top = target; topCount = count; tied = false; }
    else if (count === topCount) tied = true;
  }
  return { eliminatedId: tied ? null : top, counts };
}

// فحص الفوز بعد كل استبعاد. عند الحسم المتزامن يسبق فوز المواطنين.
export function checkWin(players) {
  let mafia = 0;
  let others = 0;
  for (const p of players.values()) {
    if (!p.alive) continue;
    if (isMafia(p.role)) mafia++;
    else others++;
  }
  if (mafia === 0) return 'citizens';
  if (mafia >= others) return 'mafia';
  return null;
}
