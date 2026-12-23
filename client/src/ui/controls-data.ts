/** The controls table from docs/DESIGN.md. The keyboard drawing reads its labels from here. */
export interface ControlRow {
  key: string;
  withBall: string;
  without: string;
}

export const CONTROLS: ControlRow[] = [
  { key: 'Arrows', withBall: 'Move', without: 'Move' },
  { key: 'E', withBall: 'Sprint', without: 'Sprint' },
  { key: 'S', withBall: 'Short pass', without: 'Switch player' },
  { key: 'A', withBall: 'Long pass, cross', without: 'Slide tackle' },
  { key: 'W', withBall: 'Through ball', without: 'Keeper rushes out' },
  { key: 'D', withBall: 'Shoot', without: 'Hold to press' },
  { key: 'C', withBall: 'Shield', without: 'Jockey' },
  { key: 'Q', withBall: 'Modifier', without: 'Hold for second-man press' },
  { key: 'Space', withBall: '', without: 'Standing tackle' },
  { key: 'Shift + arrows', withBall: 'Skill move', without: 'Switch by direction' },
];

export const COMBOS: { keys: string[]; label: string }[] = [
  { keys: ['Q', 'W'], label: 'Lofted through ball' },
  { keys: ['Z', 'D'], label: 'Finesse shot' },
  { keys: ['Q', 'D'], label: 'Chip' },
  { keys: ['Z', 'W'], label: 'One-two' },
];
