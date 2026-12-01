// 公司适配器公共类型 —— 把旧代码里「隐式适配器接口」显式化（新增公司类型只需实现 CompanyAdapter）
export type Stat = 'MAN' | 'INT' | 'END';
export type SpecialAbility = 'Cleaner' | 'Manager' | 'Secretary' | 'Marketer' | 'Trainer';

/** 岗位定义（registry 归一化产物 / 兜底表条目，二者同构） */
export interface PositionDef {
  name: string;
  primary: Stat | null;
  req: number;
  secondary: Stat | null;
  req2: number;
  gain: Partial<Record<Stat, number>>;
  special: SpecialAbility | null;
  order: number;
}

export interface CapacityTier {
  employees: number;
  cost: number;
}

export interface CompanyAdapter {
  typeId: number;
  name: string;
  nameCN: string;
  /** 容量阶梯（官方 Wiki：8 → 20 人） */
  capacityLadder?: CapacityTier[];
  /** 岗位兜底表：API 归一化缺失字段时回退（name 字段可省略，由 mergePositions 补齐） */
  positionsFallback: Record<string, Omit<PositionDef, 'name' | 'order'> & { name?: string; order?: number }>;
  /** 硬编制岗位（算法永不移动现任者）；对应岗位须携带 special */
  hardPositions?: string[];
  /** 编制预设：容量档 → 岗位目标人数 */
  staffingPresets?: Record<number, Record<string, number>>;
  presetVerified?: number[];
  staffingDefaultCapacity?: number;
  /** 岗位职责说明（hover 卡） */
  positionNotes?: Record<string, string>;
  product?: { name: string; rrp: number };
}
