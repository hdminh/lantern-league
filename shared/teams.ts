import type { Kit, PlayerInfo, Role, TeamInfo } from './types.ts';

/* ------------------------------ Player rows ------------------------------ */

const SKIN = {
  porcelain: '#f3d3bd',
  sand: '#e6b894',
  honey: '#d19a6c',
  olive: '#b98556',
  copper: '#a2683f',
  chestnut: '#7f4d2e',
  umber: '#5f3823',
  ebony: '#432719',
} as const;

const HAIR = {
  black: '#17130f',
  espresso: '#2e1f17',
  brown: '#54361f',
  auburn: '#6f2f1a',
  ginger: '#b4561f',
  sandy: '#a98455',
  blond: '#d9b768',
  ash: '#8d877d',
} as const;

const BOOTS = {
  white: '#f4f1ea',
  black: '#1b1b1f',
  amber: '#f2a52b',
  coral: '#ef6a5a',
  teal: '#1fa39a',
  silver: '#b9c0c7',
  cobalt: '#2f62d0',
} as const;

/** pace, shooting, passing, dribbling, defending, physical, keeping */
type RatingRow = [number, number, number, number, number, number, number];
/** The role is filled in from the formation, so the two cannot disagree. */
type SquadRow = Omit<PlayerInfo, 'role'>;

function look(
  skin: keyof typeof SKIN,
  hair: keyof typeof HAIR,
  hairStyle: PlayerInfo['look']['hairStyle'],
  height: number,
  boots: keyof typeof BOOTS,
): PlayerInfo['look'] {
  return { skin: SKIN[skin], hair: HAIR[hair], hairStyle, height, boots: BOOTS[boots] };
}

function player(name: string, number: number, pos: string, r: RatingRow, looks: PlayerInfo['look']): SquadRow {
  const [pace, shooting, passing, dribbling, defending, physical, keeping] = r;
  return {
    name,
    number,
    pos,
    ratings: { pace, shooting, passing, dribbling, defending, physical, keeping },
    look: looks,
  };
}

/** Formation "4-2-3-1" means 4 defenders, 5 midfielders in two lines and 1 forward. */
function roleOf(formation: string, slot: number): Role {
  if (slot === 0) return 'GK';
  const lines = formation.split('-').map(Number);
  if (slot <= lines[0]) return 'DF';
  return slot > 10 - lines[lines.length - 1] ? 'FW' : 'MF';
}

function squad(formation: TeamInfo['formation'], rows: SquadRow[]): Pick<TeamInfo, 'formation' | 'players'> {
  return { formation, players: rows.map((row, slot) => ({ ...row, role: roleOf(formation.name, slot) })) };
}

/* ------------------------------ Keeper kits ------------------------------ */

// Every club has one keeper kit, so it has to stand out from all sixteen outfield shirts and from the turf.
// These two hues are reserved for keepers. Do not use them for an outfield shirt.
const LIME_KEEPER: Kit = {
  shirt: '#c9f23a', accent: '#24331a', shorts: '#24331a', socks: '#c9f23a', text: '#18210f', pattern: 'plain',
};
const PINK_KEEPER: Kit = {
  shirt: '#ff5cae', accent: '#3a1030', shorts: '#3a1030', socks: '#ff5cae', text: '#2a0a22', pattern: 'plain',
};

/* --------------------------------- Clubs --------------------------------- */

// Slot x runs from -1 (own goal) to +1 (opponent goal). Negative z is the left of a side attacking +x.
// The mean outfield rating is 70 at every club. Style moves points between attributes, never adds them.
export const TEAMS: readonly TeamInfo[] = [
  {
    // Quick, tricky wide forwards. Light at the back.
    id: 'harbour-kites',
    name: 'Harbour Kites',
    short: 'HKS',
    tagline: 'Give the wind something to chase.',
    colors: ['#c5301f', '#f6e9cf'],
    kits: [
      { shirt: '#c5301f', accent: '#a3212f', shorts: '#1d2f3f', socks: '#c5301f', text: '#fff6e6', pattern: 'halves' },
      { shirt: '#f6e9cf', accent: '#c5301f', shorts: '#f6e9cf', socks: '#1d2f3f', text: '#1d2f3f', pattern: 'chevron' },
    ],
    keeperKit: { ...LIME_KEEPER },
    ...squad({
      name: '4-3-3',
      slots: [
        { x: -0.95, z: 0 },
        { x: -0.58, z: -0.72 }, { x: -0.65, z: -0.25 }, { x: -0.65, z: 0.25 }, { x: -0.58, z: 0.72 },
        { x: -0.2, z: 0 }, { x: -0.03, z: -0.36 }, { x: -0.03, z: 0.36 },
        { x: 0.4, z: -0.74 }, { x: 0.48, z: 0 }, { x: 0.4, z: 0.74 },
      ],
    }, [
      player('Dorvan Pellisk', 1, 'GK', [60, 41, 62, 52, 43, 64, 79], look('honey', 'espresso', 2, 1.88, 'cobalt')),
      player('Jeskin Walloume', 3, 'LB', [81, 53, 69, 73, 70, 65, 46], look('chestnut', 'espresso', 0, 1.80, 'silver')),
      player('Brannic Odderby', 5, 'CB', [72, 46, 62, 60, 76, 75, 43], look('copper', 'black', 4, 1.93, 'black')),
      player('Kelvo Strandrick', 4, 'CB', [72, 46, 64, 65, 80, 79, 45], look('sand', 'brown', 1, 1.90, 'white')),
      player('Ruven Tasselmoor', 22, 'RB', [82, 50, 67, 73, 67, 61, 40], look('ebony', 'espresso', 3, 1.78, 'amber')),
      player('Yoric Quellane', 6, 'CDM', [74, 63, 73, 75, 73, 75, 43], look('olive', 'brown', 3, 1.88, 'teal')),
      player('Pirro Farrowike', 8, 'CM', [78, 69, 77, 78, 63, 67, 47], look('umber', 'black', 4, 1.74, 'coral')),
      player('Caddo Vennimar', 14, 'CM', [73, 70, 74, 74, 61, 64, 47], look('porcelain', 'auburn', 2, 1.83, 'silver')),
      player('Zephan Kitterole', 11, 'LW', [95, 81, 74, 95, 44, 61, 43], look('ebony', 'blond', 1, 1.70, 'white')),
      player('Lisk Arrendow', 9, 'ST', [86, 85, 65, 79, 41, 69, 42], look('umber', 'brown', 0, 1.80, 'coral')),
      player('Talio Brisewen', 7, 'RW', [95, 81, 70, 91, 42, 57, 44], look('chestnut', 'black', 2, 1.68, 'black')),
    ]),
  },
  {
    // Tireless pressing side. Runs and tackles more than it creates.
    id: 'rainmarket',
    name: 'Rainmarket Athletic',
    short: 'RMK',
    tagline: 'Ninety minutes of downpour.',
    colors: ['#2f4fd0', '#cbe4f4'],
    kits: [
      { shirt: '#2f4fd0', accent: '#4a78e0', shorts: '#1a2157', socks: '#2f4fd0', text: '#ffffff', pattern: 'hoops' },
      { shirt: '#cbe4f4', accent: '#2f4fd0', shorts: '#2f4fd0', socks: '#cbe4f4', text: '#1a2157', pattern: 'sash' },
    ],
    keeperKit: { ...PINK_KEEPER },
    ...squad({
      name: '4-4-2',
      slots: [
        { x: -0.95, z: 0 },
        { x: -0.56, z: -0.7 }, { x: -0.63, z: -0.24 }, { x: -0.63, z: 0.24 }, { x: -0.56, z: 0.7 },
        { x: -0.02, z: -0.72 }, { x: -0.12, z: -0.24 }, { x: -0.12, z: 0.24 }, { x: -0.02, z: 0.72 },
        { x: 0.38, z: -0.2 }, { x: 0.47, z: 0.18 },
      ],
    }, [
      player('Oluro Namberash', 1, 'GK', [57, 40, 59, 47, 46, 74, 80], look('copper', 'black', 3, 1.87, 'teal')),
      player('Tamsu Veliqar', 12, 'LB', [81, 51, 69, 67, 78, 76, 44], look('olive', 'sandy', 0, 1.79, 'cobalt')),
      player('Harrow Deshimole', 4, 'CB', [69, 43, 60, 53, 86, 87, 46], look('honey', 'espresso', 4, 1.89, 'amber')),
      player('Bektu Orranvay', 15, 'CB', [65, 40, 59, 52, 83, 82, 42], look('sand', 'ginger', 1, 1.85, 'silver')),
      player('Niro Cassadune', 2, 'RB', [79, 50, 71, 64, 79, 74, 42], look('porcelain', 'black', 1, 1.81, 'black')),
      player('Savu Thulamere', 11, 'LM', [82, 68, 73, 76, 60, 67, 46], look('umber', 'espresso', 4, 1.80, 'white')),
      player('Rakko Imbervane', 8, 'CM', [77, 68, 82, 75, 79, 83, 44], look('copper', 'espresso', 2, 1.83, 'teal')),
      player('Emeku Paldorin', 6, 'CM', [74, 68, 77, 69, 76, 79, 43], look('ebony', 'blond', 0, 1.84, 'amber')),
      player('Jairu Sombrelle', 17, 'RM', [77, 63, 69, 72, 60, 65, 46], look('sand', 'blond', 3, 1.72, 'cobalt')),
      player('Kesho Marrivand', 10, 'ST', [80, 79, 67, 73, 53, 82, 44], look('porcelain', 'ash', 2, 1.79, 'coral')),
      player('Dilo Wexanti', 9, 'ST', [76, 75, 61, 72, 47, 77, 47], look('chestnut', 'brown', 1, 1.80, 'cobalt')),
    ]),
  },
  {
    // Patient passing through a deep pair and a gifted ten. Short on pace and muscle.
    id: 'saltwind',
    name: 'Saltwind',
    short: 'SLW',
    tagline: 'Let the ball do the sailing.',
    colors: ['#177e83', '#f3efe4'],
    kits: [
      { shirt: '#f3efe4', accent: '#177e83', shorts: '#177e83', socks: '#f3efe4', text: '#0f3a44', pattern: 'sash' },
      { shirt: '#0d3f5c', accent: '#2f8296', shorts: '#0d3f5c', socks: '#2f8296', text: '#f3efe4', pattern: 'chevron' },
    ],
    keeperKit: { ...PINK_KEEPER },
    ...squad({
      name: '4-2-3-1',
      slots: [
        { x: -0.95, z: 0 },
        { x: -0.57, z: -0.7 }, { x: -0.65, z: -0.24 }, { x: -0.65, z: 0.24 }, { x: -0.57, z: 0.7 },
        { x: -0.2, z: -0.22 }, { x: -0.2, z: 0.22 },
        { x: 0.1, z: -0.66 }, { x: 0.08, z: 0 }, { x: 0.1, z: 0.66 },
        { x: 0.46, z: 0 },
      ],
    }, [
      player('Haldo Brynnsalt', 1, 'GK', [50, 42, 74, 56, 43, 65, 79], look('honey', 'blond', 4, 1.92, 'amber')),
      player('Eskar Molvay', 18, 'LB', [73, 52, 79, 72, 72, 65, 42], look('olive', 'auburn', 0, 1.74, 'white')),
      player('Torvin Keldrasse', 5, 'CB', [63, 46, 70, 60, 82, 78, 44], look('umber', 'black', 3, 1.87, 'teal')),
      player('Anselo Grivemont', 23, 'CB', [62, 46, 70, 61, 81, 75, 47], look('honey', 'ash', 4, 1.92, 'coral')),
      player('Maddric Ullensay', 2, 'RB', [72, 54, 77, 73, 74, 65, 44], look('sand', 'black', 2, 1.79, 'black')),
      player('Freno Skarrowby', 6, 'CDM', [68, 66, 89, 75, 83, 76, 46], look('chestnut', 'black', 0, 1.88, 'silver')),
      player('Leddo Sandrivelle', 16, 'CDM', [63, 57, 82, 72, 77, 70, 47], look('porcelain', 'sandy', 1, 1.81, 'coral')),
      player('Osk Perrinholt', 11, 'LM', [78, 69, 82, 80, 56, 57, 45], look('ebony', 'black', 3, 1.75, 'amber')),
      player('Cormo Bellasund', 10, 'CAM', [73, 80, 95, 88, 54, 61, 40], look('olive', 'brown', 2, 1.79, 'teal')),
      player('Viggan Ostrell', 7, 'RM', [73, 65, 80, 80, 53, 55, 43], look('copper', 'blond', 0, 1.74, 'cobalt')),
      player('Yannel Driftmere', 9, 'ST', [75, 80, 72, 77, 45, 72, 41], look('copper', 'black', 3, 1.80, 'silver')),
    ]),
  },
  {
    // Two heavy finishers fed early. Rough passing in between.
    id: 'kilnmoor',
    name: 'Kilnmoor',
    short: 'KLN',
    tagline: 'Slow to light. Hard to put out.',
    colors: ['#2b272c', '#ff7a33'],
    kits: [
      { shirt: '#2a262b', accent: '#ff7a33', shorts: '#2a262b', socks: '#ff7a33', text: '#ffd9b8', pattern: 'chevron' },
      { shirt: '#f7bd92', accent: '#2a262b', shorts: '#f7bd92', socks: '#2a262b', text: '#2a1a16', pattern: 'sash' },
    ],
    keeperKit: { ...LIME_KEEPER },
    ...squad({
      name: '3-5-2',
      slots: [
        { x: -0.95, z: 0 },
        { x: -0.6, z: -0.42 }, { x: -0.66, z: 0 }, { x: -0.6, z: 0.42 },
        { x: -0.08, z: -0.82 }, { x: -0.04, z: -0.32 }, { x: -0.2, z: 0 }, { x: -0.04, z: 0.32 }, { x: -0.08, z: 0.82 },
        { x: 0.4, z: -0.2 }, { x: 0.48, z: 0.16 },
      ],
    }, [
      player('Grado Kolvenash', 13, 'GK', [51, 46, 56, 44, 45, 78, 80], look('porcelain', 'espresso', 4, 1.93, 'black')),
      player('Mirrek Cindrowe', 4, 'CB', [62, 52, 57, 55, 81, 85, 45], look('sand', 'ginger', 1, 1.89, 'white')),
      player('Bastun Fornagrel', 5, 'CB', [63, 55, 62, 60, 84, 85, 40], look('ebony', 'espresso', 4, 1.88, 'silver')),
      player('Drovo Ashkandel', 21, 'CB', [59, 51, 55, 53, 76, 83, 44], look('chestnut', 'black', 1, 1.90, 'white')),
      player('Ilkar Tarnovelle', 3, 'LWB', [78, 64, 68, 71, 68, 75, 46], look('umber', 'espresso', 0, 1.75, 'amber')),
      player('Sorrik Blazimer', 8, 'CM', [70, 78, 76, 73, 69, 75, 42], look('honey', 'espresso', 3, 1.83, 'cobalt')),
      player('Petch Vulkarra', 6, 'CDM', [62, 67, 69, 68, 74, 82, 41], look('olive', 'brown', 2, 1.85, 'teal')),
      player('Rodrek Smolvaine', 14, 'CM', [67, 74, 75, 73, 64, 75, 46], look('chestnut', 'brown', 4, 1.81, 'black')),
      player('Axto Pyrendal', 2, 'RWB', [77, 66, 70, 70, 71, 73, 47], look('copper', 'brown', 2, 1.77, 'coral')),
      player('Fenno Garrowmir', 10, 'ST', [77, 93, 62, 74, 41, 82, 41], look('porcelain', 'brown', 1, 1.88, 'white')),
      player('Zolto Hearthuin', 9, 'ST', [80, 95, 66, 81, 46, 84, 47], look('honey', 'sandy', 3, 1.83, 'amber')),
    ]),
  },
  {
    // Five across the back, then two fast forwards into the space.
    id: 'mangrove-rovers',
    name: 'Mangrove Rovers',
    short: 'MGV',
    tagline: 'Rooted deep. Gone with the tide.',
    colors: ['#d99a1e', '#43261a'],
    kits: [
      { shirt: '#d7971c', accent: '#f0cf83', shorts: '#43261a', socks: '#d7971c', text: '#2c160d', pattern: 'stripes' },
      { shirt: '#43261a', accent: '#d7971c', shorts: '#43261a', socks: '#d7971c', text: '#fbe7bd', pattern: 'sash' },
    ],
    keeperKit: { ...PINK_KEEPER },
    ...squad({
      name: '5-3-2',
      slots: [
        { x: -0.95, z: 0 },
        { x: -0.54, z: -0.82 }, { x: -0.63, z: -0.4 }, { x: -0.68, z: 0 }, { x: -0.63, z: 0.4 }, { x: -0.54, z: 0.82 },
        { x: -0.06, z: -0.42 }, { x: -0.2, z: 0 }, { x: -0.06, z: 0.42 },
        { x: 0.44, z: -0.24 }, { x: 0.38, z: 0.22 },
      ],
    }, [
      player('Bomaru Estuval', 1, 'GK', [58, 40, 55, 48, 49, 71, 81], look('sand', 'ash', 0, 1.88, 'teal')),
      player('Kwillo Rhizamond', 3, 'LWB', [83, 56, 68, 75, 76, 70, 44], look('umber', 'blond', 3, 1.77, 'coral')),
      player('Tobiro Lagunesh', 4, 'CB', [70, 42, 55, 59, 88, 78, 43], look('olive', 'brown', 1, 1.89, 'black')),
      player('Mannaru Deltavoy', 5, 'CB', [74, 46, 65, 60, 93, 84, 45], look('ebony', 'espresso', 4, 1.93, 'silver')),
      player('Quado Sillimaro', 24, 'CB', [67, 42, 58, 56, 82, 78, 40], look('porcelain', 'auburn', 0, 1.92, 'cobalt')),
      player('Ayoro Brackenesh', 2, 'RWB', [82, 54, 66, 73, 75, 72, 47], look('ebony', 'espresso', 2, 1.74, 'teal')),
      player('Lumo Tidevarro', 8, 'CM', [77, 66, 72, 75, 72, 73, 43], look('umber', 'black', 1, 1.76, 'amber')),
      player('Chekko Palumbrin', 6, 'CDM', [71, 61, 72, 72, 84, 79, 43], look('sand', 'espresso', 2, 1.87, 'white')),
      player('Samoru Okandrel', 19, 'CM', [70, 66, 69, 73, 69, 70, 42], look('honey', 'espresso', 4, 1.83, 'cobalt')),
      player('Intaro Crassivelle', 7, 'ST', [89, 82, 66, 80, 49, 73, 44], look('chestnut', 'black', 0, 1.84, 'silver')),
      player('Raffo Moluvane', 11, 'ST', [83, 77, 63, 78, 47, 73, 47], look('olive', 'ginger', 3, 1.79, 'black')),
    ]),
  },
  {
    // Dribblers everywhere. Beautiful until it loses the ball.
    id: 'violet-tram',
    name: 'Violet Tram',
    short: 'VTR',
    tagline: 'Last stop, the far post.',
    colors: ['#7a3cb4', '#ffcf5a'],
    kits: [
      { shirt: '#6f35a8', accent: '#9563cc', shorts: '#3b1c5e', socks: '#6f35a8', text: '#ffffff', pattern: 'stripes' },
      { shirt: '#e2d4f4', accent: '#6f35a8', shorts: '#6f35a8', socks: '#e2d4f4', text: '#3b1c5e', pattern: 'sash' },
    ],
    keeperKit: { ...LIME_KEEPER },
    ...squad({
      name: '4-3-3',
      slots: [
        { x: -0.95, z: 0 },
        { x: -0.55, z: -0.74 }, { x: -0.64, z: -0.26 }, { x: -0.64, z: 0.26 }, { x: -0.55, z: 0.74 },
        { x: -0.18, z: -0.28 }, { x: -0.18, z: 0.28 }, { x: 0.08, z: 0 },
        { x: 0.38, z: -0.66 }, { x: 0.5, z: 0 }, { x: 0.38, z: 0.66 },
      ],
    }, [
      player('Luzan Ferroline', 1, 'GK', [56, 43, 68, 59, 41, 62, 79], look('copper', 'black', 1, 1.91, 'coral')),
      player('Emmero Tramontade', 20, 'LB', [76, 55, 72, 76, 69, 64, 40], look('umber', 'espresso', 0, 1.78, 'coral')),
      player('Casimo Viorette', 4, 'CB', [69, 48, 65, 68, 79, 80, 40], look('chestnut', 'black', 4, 1.83, 'silver')),
      player('Odrien Plombastel', 5, 'CB', [64, 46, 66, 65, 73, 74, 47], look('ebony', 'brown', 2, 1.84, 'teal')),
      player('Benoir Caldessy', 2, 'RB', [80, 54, 74, 74, 66, 66, 42], look('porcelain', 'black', 3, 1.75, 'cobalt')),
      player('Remic Lavendrasse', 6, 'CM', [71, 71, 85, 85, 61, 68, 40], look('copper', 'black', 4, 1.77, 'amber')),
      player('Tisto Montevrille', 8, 'CM', [71, 68, 78, 79, 61, 67, 45], look('sand', 'blond', 0, 1.81, 'black')),
      player('Jorvel Pantograve', 10, 'CAM', [81, 81, 89, 95, 51, 62, 41], look('honey', 'brown', 3, 1.77, 'white')),
      player('Sylvar Amethorne', 7, 'LW', [88, 76, 75, 93, 40, 56, 41], look('olive', 'blond', 1, 1.69, 'silver')),
      player('Marlun Corvaliese', 9, 'ST', [78, 83, 67, 80, 40, 68, 43], look('porcelain', 'espresso', 2, 1.84, 'teal')),
      player('Nildo Railleaux', 27, 'RW', [84, 74, 70, 86, 40, 53, 43], look('chestnut', 'espresso', 4, 1.70, 'amber')),
    ]),
  },
  {
    // The hardest defence in the league, and the slowest legs.
    id: 'north-quarry',
    name: 'North Quarry',
    short: 'NQY',
    tagline: 'Bring a bigger hammer.',
    colors: ['#333f4e', '#d3d9dc'],
    kits: [
      { shirt: '#333f4e', accent: '#566475', shorts: '#1f2731', socks: '#333f4e', text: '#ffffff', pattern: 'hoops' },
      { shirt: '#d3d9dc', accent: '#8f3a2c', shorts: '#333f4e', socks: '#d3d9dc', text: '#1f2731', pattern: 'chevron' },
    ],
    keeperKit: { ...LIME_KEEPER },
    ...squad({
      name: '4-4-2',
      slots: [
        { x: -0.95, z: 0 },
        { x: -0.62, z: -0.64 }, { x: -0.68, z: -0.22 }, { x: -0.68, z: 0.22 }, { x: -0.62, z: 0.64 },
        { x: -0.1, z: -0.66 }, { x: -0.18, z: -0.2 }, { x: -0.18, z: 0.2 }, { x: -0.1, z: 0.66 },
        { x: 0.44, z: -0.16 }, { x: 0.35, z: 0.2 },
      ],
    }, [
      player('Gunnor Stonnevik', 1, 'GK', [46, 40, 60, 43, 50, 80, 81], look('sand', 'espresso', 3, 1.86, 'white')),
      player('Hadrek Slaithmoor', 3, 'LB', [70, 50, 69, 64, 80, 78, 46], look('umber', 'black', 0, 1.76, 'black')),
      player('Bjorrun Granzehold', 5, 'CB', [61, 47, 65, 53, 94, 92, 44], look('ebony', 'blond', 1, 1.93, 'coral')),
      player('Ostrek Cragmundsen', 6, 'CB', [56, 43, 63, 50, 90, 92, 43], look('olive', 'black', 2, 1.83, 'cobalt')),
      player('Wulmar Tordenbruk', 16, 'RB', [71, 51, 71, 62, 76, 73, 44], look('honey', 'brown', 0, 1.80, 'cobalt')),
      player('Dunnok Ferrowgate', 11, 'LM', [76, 69, 76, 73, 62, 70, 40], look('copper', 'brown', 4, 1.70, 'silver')),
      player('Einno Shalevard', 4, 'CM', [65, 72, 83, 70, 75, 80, 46], look('honey', 'auburn', 1, 1.79, 'amber')),
      player('Magden Basaltren', 8, 'CM', [64, 68, 77, 71, 71, 76, 46], look('olive', 'sandy', 2, 1.82, 'black')),
      player('Rurrek Hamrelow', 7, 'RM', [77, 69, 76, 75, 62, 72, 47], look('sand', 'ginger', 3, 1.74, 'white')),
      player('Stevren Lodeskar', 9, 'ST', [76, 83, 70, 74, 53, 84, 46], look('porcelain', 'ash', 0, 1.82, 'teal')),
      player('Klavo Irrenquast', 22, 'ST', [71, 76, 63, 69, 49, 81, 45], look('ebony', 'espresso', 4, 1.88, 'coral')),
    ]),
  },
  {
    // No weak area, with clean strikers of the ball from range.
    id: 'glasswater',
    name: 'Glasswater',
    short: 'GLS',
    tagline: 'Still surface. Fast current.',
    colors: ['#36c3cf', '#15224d'],
    kits: [
      { shirt: '#36c3cf', accent: '#15224d', shorts: '#15224d', socks: '#36c3cf', text: '#0e1838', pattern: 'chevron' },
      { shirt: '#15224d', accent: '#2f5fa8', shorts: '#36c3cf', socks: '#15224d', text: '#e8fbfb', pattern: 'sash' },
    ],
    keeperKit: { ...PINK_KEEPER },
    ...squad({
      name: '4-2-3-1',
      slots: [
        { x: -0.95, z: 0 },
        { x: -0.55, z: -0.72 }, { x: -0.63, z: -0.26 }, { x: -0.63, z: 0.26 }, { x: -0.55, z: 0.72 },
        { x: -0.18, z: -0.26 }, { x: -0.18, z: 0.26 },
        { x: 0.1, z: -0.7 }, { x: 0.1, z: 0 }, { x: 0.06, z: 0.7 },
        { x: 0.5, z: 0 },
      ],
    }, [
      player('Adrel Mirrowick', 1, 'GK', [53, 44, 68, 51, 44, 68, 80], look('copper', 'black', 2, 1.90, 'silver')),
      player('Therric Canalune', 3, 'LB', [77, 59, 73, 68, 74, 66, 41], look('chestnut', 'blond', 1, 1.73, 'white')),
      player('Ewrin Sluysmere', 4, 'CB', [63, 46, 65, 55, 82, 79, 42], look('umber', 'black', 3, 1.90, 'amber')),
      player('Kaivo Reflandre', 14, 'CB', [65, 48, 67, 56, 80, 80, 41], look('copper', 'black', 2, 1.85, 'black')),
      player('Noruel Prismund', 2, 'RB', [77, 56, 71, 67, 72, 65, 43], look('olive', 'blond', 0, 1.79, 'teal')),
      player('Mattivo Clarenzole', 6, 'CDM', [65, 65, 80, 71, 79, 74, 46], look('umber', 'espresso', 1, 1.82, 'cobalt')),
      player('Sorvane Rippelstad', 8, 'CDM', [67, 63, 80, 67, 79, 72, 47], look('chestnut', 'blond', 3, 1.87, 'coral')),
      player('Darveo Aquilonde', 11, 'LM', [84, 80, 82, 81, 60, 65, 47], look('honey', 'brown', 4, 1.73, 'amber')),
      player('Levanto Crystovar', 10, 'CAM', [73, 86, 85, 80, 48, 59, 47], look('sand', 'ginger', 1, 1.79, 'coral')),
      player('Izzakel Pondarelle', 17, 'RM', [80, 68, 77, 78, 53, 57, 40], look('porcelain', 'espresso', 2, 1.75, 'teal')),
      player('Ulvo Veerlisse', 9, 'ST', [77, 87, 70, 75, 46, 73, 43], look('ebony', 'espresso', 4, 1.87, 'black')),
    ]),
  },
];

/* --------------------------------- Lookup --------------------------------- */

const BY_ID: ReadonlyMap<string, TeamInfo> = new Map(TEAMS.map((team) => [team.id, team]));

export function isTeamId(id: string): boolean {
  return BY_ID.has(id);
}

/** Unknown ids fall back to the first club, so a stale save or a bad message cannot break a match. */
export function getTeam(id: string): TeamInfo {
  return BY_ID.get(id) ?? TEAMS[0];
}

/* ------------------------------- Kit choice ------------------------------- */

/** OKLab distance below which two shirts are too close to tell apart from the broadcast camera. Black to white is 1. */
const MIN_SHIRT_DISTANCE = 0.2;

/** Share of the shirt that each pattern paints in the accent colour. */
const ACCENT_SHARE: Record<Kit['pattern'], number> = {
  plain: 0, stripes: 0.5, hoops: 0.5, halves: 0.5, sash: 0.2, chevron: 0.2,
};

type Triple = [number, number, number];

function toLinear(hex: string): Triple {
  const channel = (at: number) => {
    const v = parseInt(hex.slice(at, at + 2), 16) / 255;
    return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  };
  return [channel(1), channel(3), channel(5)];
}

/** OKLab rather than CIELAB, which overrates saturated blues and would call blue against slate a clear pairing. */
function toOklab([r, g, b]: Triple): Triple {
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  return [
    0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
  ];
}

function colourDistance(a: Triple, b: Triple): number {
  const [l1, a1, b1] = toOklab(a);
  const [l2, a2, b2] = toOklab(b);
  return Math.hypot(l1 - l2, a1 - a2, b1 - b2);
}

/** What the shirt looks like from far away, where the pattern blurs into one colour. */
function blurred(kit: Kit): Triple {
  const share = ACCENT_SHARE[kit.pattern];
  const base = toLinear(kit.shirt);
  const accent = toLinear(kit.accent);
  return [0, 1, 2].map((i) => base[i] * (1 - share) + accent[i] * share) as Triple;
}

/** The worse of the base-colour distance (radar, UI) and the blurred distance (players on the pitch). */
function shirtDistance(a: Kit, b: Kit): number {
  return Math.min(colourDistance(toLinear(a.shirt), toLinear(b.shirt)), colourDistance(blurred(a), blurred(b)));
}

/** Kit index for each side. The home side a always keeps kit 0. */
export function pickKits(a: string, b: string): [0 | 1, 0 | 1] {
  const home = getTeam(a).kits[0];
  const [first, clash] = getTeam(b).kits;
  const asIs = shirtDistance(home, first);
  if (asIs >= MIN_SHIRT_DISTANCE) return [0, 0];
  return [0, shirtDistance(home, clash) > asIs ? 1 : 0];
}
