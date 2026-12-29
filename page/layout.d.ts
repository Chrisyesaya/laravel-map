interface Line { columns: string[]; table: string; ref_columns: string[]; optional: boolean; one_to_one: boolean; joined?: boolean }
interface Table { name: string; columns: { name: string }[]; foreign_keys: Line[] }
export const WIDTH: number;
export function joinsOf(steps: object[], tables: Table[]): { from: string; fk: Line }[];
export function arrange(tables: Table[], shown: (t: Table) => { name: string }[], few?: number): { positions: Map<string, { x: number; y: number }>; bends: Map<string, unknown> };
