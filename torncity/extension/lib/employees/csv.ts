// CSV 数据映射（自旧 exportCurrentCSV 抽出为纯函数；下载动作在 store）
import type { CellCtx, EmpRow } from './types';
import { COLS } from './columns';

export function buildCsvRows(rows: EmpRow[], ctx: CellCtx): { headers: string[]; data: unknown[][] } {
  const headers = COLS.map((c) => c.label);
  const data = rows.map((r) => COLS.map((c) => {
    switch (c.key) {
      case 'position': return r.position;
      case 'days': return r.days;
      case 'man': case 'int': case 'end': return r.stats[c.key.toUpperCase() as 'MAN' | 'INT' | 'END'];
      case 'wsEff': return r.wsEff;
      case 'pred': return r.pred ?? '';
      case 'last': return r.lastTs ? new Date(r.lastTs * 1000).toISOString() : '';
      case 'name': return r.name;
      case 'settled': return r.settled;
      case 'merits': return r.merits;
      case 'dirEdu': return r.dirEdu;
      case 'mgmt': return r.mgmt;
      case 'addiction': return r.addiction;
      case 'inactivity': return r.inactivity;
      case 'total': return r.total;
      case 'wage': return r.wage;
      case 'fit': return r.cf != null ? (r.cf * 100).toFixed(1) + '%' : '';
      case 'book': return r.book;
      case 'gender': return r.wrongGender;
      case 'state': return r.state;
      case 'xan': {
        const perDay = ctx.xan.get(r.id)?.perDay;
        return perDay != null ? perDay.toFixed(2) : '';
      }
      case 'gap': return r.pred != null ? r.pred - r.wsEff : '';
      case 'epm': return r.epm != null ? r.epm.toFixed(2) : '';
      case 'risk': return `${r.riskLevel}(${r.riskScore})`;
      case 'train': return r.trainTs ? new Date(r.trainTs * 1000).toISOString() : '';
      default: return '';
    }
  }));
  return { headers, data };
}
