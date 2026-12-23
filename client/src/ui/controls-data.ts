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
  { key: 'C', withBall: 'Shield, stop a pass dead', without: 'Jockey' },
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

/**
 * Skill moves as shared/engine/skills.ts picks them. Directions count from where the player faces.
 * Without "running" the speed makes no difference.
 */
export const SKILLS: { keys: string; move: string; running?: string }[] = [
  { keys: 'Shift + forward', move: 'Stepovers', running: 'Stepovers, at a sprint knock it past' },
  { keys: 'Shift + diagonal', move: 'Body feint' },
  { keys: 'Shift + sideways', move: 'Foot to foot', running: 'Roulette' },
  { keys: 'Shift + back', move: 'Drag back', running: 'Cruyff turn' },
  { keys: 'Shift + Z + arrow', move: 'Elastico, not with a back arrow' },
  { keys: 'Shift + Q + arrow', move: 'Rainbow flick, forward or diagonal only' },
  { keys: 'Hold D, press S', move: 'Fake shot, the arrows choose the way out' },
];
