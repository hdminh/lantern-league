import type { LobbyPlayer, RoomInfo } from '../../../../shared/types.ts';
import { getTeam } from '../../../../shared/teams.ts';
import { copyFrom } from '../clipboard.ts';
import { createClubPicker, TEAM_IDS } from '../clubs.ts';
import { crest } from '../crest.ts';
import { flagCell, h, textCell } from '../dom.ts';
import { button, screenHead, ticket } from './shared.ts';
import type { Host, Screen } from './shared.ts';

export interface RoomScreen extends Screen {
  /** The best invite link comes first. */
  update(room: RoomInfo, inviteUrls: string[]): void;
  /** Forget the last room, so the next one starts clean. */
  reset(): void;
}

/** Server echoes of older picks are ignored for this long after a local pick. */
const ECHO_MS = 700;

function createSeat(role: string) {
  const badge = h('div', { class: 'seat-crest' });
  const name = h('p', { class: 'seat-name' });
  const club = h('p', { class: 'seat-club' });
  const state = h('p', { class: 'seat-state' });
  const el = h(
    'div',
    { class: 'seat' },
    badge,
    h('div', { class: 'seat-text' }, h('p', { class: 'label' }, role), name, club),
    state,
  );
  const setName = textCell(name);
  const setClub = textCell(club);
  const setState = textCell(state);
  const setReady = flagCell(el, 'is-ready');
  const setEmpty = flagCell(el, 'is-empty');
  let shownTeam = '';

  return {
    el,
    update(player: LobbyPlayer | null): void {
      setEmpty(player === null);
      setReady(Boolean(player?.ready && player.connected));
      const team = player?.team ?? '';
      if (team !== shownTeam) {
        shownTeam = team;
        badge.replaceChildren(...(team ? [crest(getTeam(team))] : []));
      }
      setName(player?.name ?? 'Empty seat');
      setClub(player ? getTeam(player.team).name : 'Waiting for your friend');
      setState(!player ? '' : !player.connected ? 'Offline' : player.ready ? 'Ready' : 'Choosing');
    },
  };
}

function statusText(you: LobbyPlayer | null, other: LobbyPlayer | null): string {
  if (!other) return 'Send your friend the code or the link. The match starts when both of you are ready.';
  if (!other.connected) return `${other.name} lost the connection. Their seat is held for a short time.`;
  if (you?.ready && other.ready) return 'Both ready. Kicking off.';
  if (you?.ready) return `Waiting for ${other.name}.`;
  if (other.ready) return `${other.name} is ready. Press Ready when you are.`;
  return 'Pick a club, then press Ready.';
}

export function roomScreen(host: Host): RoomScreen {
  let latest: RoomInfo | null = null;
  let pickedAt = -Infinity;
  let resync = 0;

  const codeText = h('p', { class: 'room-code' });
  const codeField = h('input', { type: 'text', readonly: true, class: 'offscreen', tabindex: '-1', 'aria-hidden': 'true' });
  const linkField = h('input', { type: 'text', readonly: true, class: 'link-field', 'aria-label': 'Invite link' });
  linkField.addEventListener('focus', () => linkField.select());

  async function copy(field: HTMLInputElement, what: string, from: HTMLButtonElement): Promise<void> {
    const copied = await copyFrom(field);
    if (copied) {
      host.toast(`${what} copied`);
      from.focus({ preventScroll: true });
      return;
    }
    host.toast(`Copying is blocked here. The ${what.toLowerCase()} is selected: press Ctrl+C or Cmd+C.`);
  }

  const copyCode = button('Copy code', () => void copy(codeField, 'Code', copyCode), { class: 'btn' });
  const copyLink = button('Copy invite link', () => void copy(linkField, 'Invite link', copyLink), { class: 'btn' });

  let links: string[] = [];
  let link = 0;
  const nextLink = () => (link + 1) % links.length;
  const tryNext = button('', () => {
    link = nextLink();
    showLink();
  }, { class: 'link-button' });
  const otherLinks = h('p', { class: 'field-note other-links' }, 'Link does not open? ', tryNext);

  function showLink(): void {
    if (linkField.value !== links[link]) linkField.value = links[link];
    otherLinks.hidden = links.length < 2;
    tryNext.textContent = `Try ${new URL(links[nextLink()]).hostname}`;
  }

  const you = createSeat('You');
  const other = createSeat('Opponent');
  const status = h('p', { class: 'room-status', role: 'status' });
  const setStatus = textCell(status);
  const setCode = textCell(codeText);

  const club = createClubPicker({
    label: 'Your club',
    value: TEAM_IDS[0],
    detail: 'brief',
    onPick: (id) => {
      pickedAt = performance.now();
      host.act({ t: 'roomTeam', team: id });
      window.clearTimeout(resync);
      resync = window.setTimeout(syncClub, ECHO_MS + 50);
    },
  });
  const ready = button('Ready', () => host.act({ t: 'roomReady', ready: !latest?.players[latest.you]?.ready }), {
    class: 'btn btn-main btn-tall',
    first: true,
  });
  const setReadyText = textCell(ready);

  function syncClub(): void {
    const mine = latest?.players[latest.you];
    if (mine && performance.now() - pickedAt > ECHO_MS) club.set(mine.team);
  }

  const back = () => {
    host.act({ t: 'leaveRoom' });
    host.go('friend');
  };
  const el = h(
    'section',
    { class: 'screen', 'aria-label': 'Room' },
    screenHead('Room', back, 'Going back leaves the room.'),
    ticket(
      [
        h(
          'div',
          { class: 'room-top' },
          h('div', {}, h('p', { class: 'label' }, 'Room code'), codeText),
          h('div', { class: 'room-copy' }, h('div', { class: 'row' }, copyCode, copyLink), linkField, otherLinks, codeField),
        ),
        h('div', { class: 'seats' }, you.el, other.el),
        status,
      ],
      [club.el, ready],
      'ticket-room',
    ),
  );

  return {
    el,
    back,
    update(room, inviteUrls) {
      latest = room;
      setCode(room.code);
      codeField.value = room.code;
      // Every room update comes through here, so keep the address that the host has picked.
      link = Math.max(0, inviteUrls.indexOf(links[link]));
      links = inviteUrls;
      showLink();
      const mine = room.players[room.you];
      const theirs = room.players[room.you === 0 ? 1 : 0];
      you.update(mine);
      other.update(theirs);
      setStatus(statusText(mine, theirs));
      setReadyText(mine?.ready ? 'Not ready' : 'Ready');
      ready.classList.toggle('btn-main', !mine?.ready);
      club.setDisabled(Boolean(mine?.ready));
      syncClub();
    },
    reset() {
      latest = null;
      links = [];
      pickedAt = -Infinity;
      window.clearTimeout(resync);
    },
  };
}
