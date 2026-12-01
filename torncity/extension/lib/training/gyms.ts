// 健身房静态表（33 家）—— 来源：冰蛙宝鉴 v3.4.19 内嵌 Jt 表（2026-11-29 抽取，只读参考）
// dots 口径：冰蛙表值 ÷10（如 George's 73 → 7.3）；0 = 该馆不可训练此属性
// 特殊馆门槛/费用见 note（专业馆比例掉档会失去资格，切换时 UI 需提示）

export type StatKey = 'strength' | 'defense' | 'speed' | 'dexterity';

export const STAT_KEYS: StatKey[] = ['strength', 'defense', 'speed', 'dexterity'];

export const STAT_LABELS: Record<StatKey, string> = {
  strength: '力量',
  defense: '防御',
  speed: '速度',
  dexterity: '敏捷',
};

/** Vladar 公式每属性常数（手册 §2.1；C 仅出现在随机项 rand(−C,C)，预测中省略） */
export const STAT_CONSTANTS: Record<StatKey, { A: number; B: number; C: number }> = {
  strength: { A: 1600, B: 1700, C: 700 },
  speed: { A: 1600, B: 2000, C: 1350 },
  dexterity: { A: 1800, B: 1500, C: 1000 },
  defense: { A: 2100, B: -600, C: 1500 },
};

export interface Gym {
  id: number;
  name: string;
  stage: number;
  cost: number;                       // 解锁会费（$）
  energy: number;                     // 单枪能量（5/10/25/50）
  dots: Record<StatKey, number>;      // 各属性训练系数（冰蛙表值 ÷10）
  special: boolean;                   // 专业馆（stage 4：有属性比例门槛，可失去资格）
  note: string;
}

const SPECIAL_NOTE = 'Requirements must be maintained to preserve access to this gym';

// prettier-ignore
export const GYM_TABLE: Gym[] = [
  { id: 1, name: 'Premier Fitness', stage: 1, cost: 10, energy: 5, dots: { strength: 2.0, speed: 2.0, defense: 2.0, dexterity: 2.0 }, special: false, note: '' },
  { id: 2, name: 'Average Joes', stage: 1, cost: 100, energy: 5, dots: { strength: 2.4, speed: 2.4, defense: 2.7, dexterity: 2.4 }, special: false, note: '' },
  { id: 3, name: "Woody's Workout Club", stage: 1, cost: 250, energy: 5, dots: { strength: 2.7, speed: 3.2, defense: 3.0, dexterity: 2.7 }, special: false, note: '' },
  { id: 4, name: 'Beach Bods', stage: 1, cost: 500, energy: 5, dots: { strength: 3.2, speed: 3.2, defense: 3.2, dexterity: 0 }, special: false, note: '' },
  { id: 5, name: 'Silver Gym', stage: 1, cost: 1e3, energy: 5, dots: { strength: 3.4, speed: 3.6, defense: 3.4, dexterity: 3.2 }, special: false, note: '' },
  { id: 6, name: 'Pour Femme', stage: 1, cost: 2500, energy: 5, dots: { strength: 3.4, speed: 3.6, defense: 3.6, dexterity: 3.8 }, special: false, note: '' },
  { id: 7, name: 'Davies Den', stage: 1, cost: 5e3, energy: 5, dots: { strength: 3.7, speed: 0, defense: 3.7, dexterity: 3.7 }, special: false, note: '' },
  { id: 8, name: 'Global Gym', stage: 1, cost: 1e4, energy: 5, dots: { strength: 4.0, speed: 4.0, defense: 4.0, dexterity: 4.0 }, special: false, note: '' },
  { id: 9, name: 'Knuckle Heads', stage: 2, cost: 5e4, energy: 10, dots: { strength: 4.8, speed: 4.4, defense: 4.0, dexterity: 4.2 }, special: false, note: '' },
  { id: 10, name: 'Pioneer Fitness', stage: 2, cost: 1e5, energy: 10, dots: { strength: 4.4, speed: 4.6, defense: 4.8, dexterity: 4.4 }, special: false, note: '' },
  { id: 11, name: 'Anabolic Anomalies', stage: 2, cost: 25e4, energy: 10, dots: { strength: 5.0, speed: 4.6, defense: 5.2, dexterity: 4.6 }, special: false, note: '' },
  { id: 12, name: 'Core', stage: 2, cost: 5e5, energy: 10, dots: { strength: 5.0, speed: 5.2, defense: 5.0, dexterity: 5.0 }, special: false, note: '' },
  { id: 13, name: 'Racing Fitness', stage: 2, cost: 1e6, energy: 10, dots: { strength: 5.0, speed: 5.4, defense: 4.8, dexterity: 5.2 }, special: false, note: '' },
  { id: 14, name: 'Complete Cardio', stage: 2, cost: 2e6, energy: 10, dots: { strength: 5.5, speed: 5.7, defense: 5.5, dexterity: 5.2 }, special: false, note: '' },
  { id: 15, name: 'Legs, Bums and Tums', stage: 2, cost: 3e6, energy: 10, dots: { strength: 0, speed: 5.5, defense: 5.5, dexterity: 5.7 }, special: false, note: '' },
  { id: 16, name: 'Deep Burn', stage: 2, cost: 5e6, energy: 10, dots: { strength: 6.0, speed: 6.0, defense: 6.0, dexterity: 6.0 }, special: false, note: '' },
  { id: 17, name: 'Apollo Gym', stage: 3, cost: 75e5, energy: 10, dots: { strength: 6.0, speed: 6.2, defense: 6.4, dexterity: 6.2 }, special: false, note: '' },
  { id: 18, name: 'Gun Shop', stage: 3, cost: 1e7, energy: 10, dots: { strength: 6.5, speed: 6.4, defense: 6.2, dexterity: 6.2 }, special: false, note: '' },
  { id: 19, name: 'Force Training', stage: 3, cost: 15e6, energy: 10, dots: { strength: 6.4, speed: 6.5, defense: 6.4, dexterity: 6.8 }, special: false, note: '' },
  { id: 20, name: "Cha Cha's", stage: 3, cost: 2e7, energy: 10, dots: { strength: 6.4, speed: 6.4, defense: 6.8, dexterity: 7.0 }, special: false, note: '' },
  { id: 21, name: 'Atlas', stage: 3, cost: 3e7, energy: 10, dots: { strength: 7.0, speed: 6.4, defense: 6.4, dexterity: 6.5 }, special: false, note: '' },
  { id: 22, name: 'Last Round', stage: 3, cost: 5e7, energy: 10, dots: { strength: 6.8, speed: 6.5, defense: 7.0, dexterity: 6.5 }, special: false, note: '' },
  { id: 23, name: 'The Edge', stage: 3, cost: 75e6, energy: 10, dots: { strength: 6.8, speed: 7.0, defense: 7.0, dexterity: 6.8 }, special: false, note: '' },
  { id: 24, name: "George's", stage: 3, cost: 1e8, energy: 10, dots: { strength: 7.3, speed: 7.3, defense: 7.3, dexterity: 7.3 }, special: false, note: '' },
  { id: 25, name: 'Balboas Gym', stage: 4, cost: 5e7, energy: 25, dots: { strength: 0, speed: 0, defense: 7.5, dexterity: 7.5 }, special: true, note: SPECIAL_NOTE },
  { id: 26, name: 'Frontline Fitness', stage: 4, cost: 5e7, energy: 25, dots: { strength: 7.5, speed: 7.5, defense: 0, dexterity: 0 }, special: true, note: SPECIAL_NOTE },
  { id: 27, name: 'Gym 3000', stage: 4, cost: 1e8, energy: 50, dots: { strength: 8.0, speed: 0, defense: 0, dexterity: 0 }, special: true, note: SPECIAL_NOTE },
  { id: 28, name: 'Mr. Isoyamas', stage: 4, cost: 1e8, energy: 50, dots: { strength: 0, speed: 0, defense: 8.0, dexterity: 0 }, special: true, note: SPECIAL_NOTE },
  { id: 29, name: 'Total Rebound', stage: 4, cost: 1e8, energy: 50, dots: { strength: 0, speed: 8.0, defense: 0, dexterity: 0 }, special: true, note: SPECIAL_NOTE },
  { id: 30, name: 'Elites', stage: 4, cost: 1e8, energy: 50, dots: { strength: 0, speed: 0, defense: 0, dexterity: 8.0 }, special: true, note: SPECIAL_NOTE },
  { id: 31, name: 'The Sports Science Lab', stage: 4, cost: 5e8, energy: 25, dots: { strength: 9.0, speed: 9.0, defense: 9.0, dexterity: 9.0 }, special: true, note: 'The use of drugs may result in the loss of membership without refunds' },
  { id: 32, name: 'Fight Club', stage: 4, cost: 2147483647, energy: 10, dots: { strength: 10.0, speed: 10.0, defense: 10.0, dexterity: 10.0 }, special: true, note: 'Membership by invite only' },
  { id: 33, name: 'The Jail Gym', stage: 0, cost: 0, energy: 5, dots: { strength: 3.4, speed: 3.4, defense: 4.6, dexterity: 0 }, special: false, note: '' },
];

/** 按 id 取馆（无效/空 → null；33 号「Jail Gym」为冰蛙读不到当前馆时的兜底含义，UI 单独处理） */
export function gymById(id: number | null | undefined): Gym | null {
  const n = Number(id);
  if (!Number.isFinite(n) || n <= 0) return null;
  return GYM_TABLE.find((g) => g.id === n) ?? null;
}

/** 该馆对该属性的 dots（0 = 不可训练） */
export function gymDots(gym: Gym, stat: StatKey): number {
  return Number(gym.dots[stat]) || 0;
}
