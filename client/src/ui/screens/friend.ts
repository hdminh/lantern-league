import { SERVER_URL, SOURCE_URL } from '../../server.ts';
import { createClubPicker, TEAM_IDS } from '../clubs.ts';
import { h, uid } from '../dom.ts';
import type { Child } from '../dom.ts';
import { cleanCode, cleanName, CODE_LENGTH, NAME_MAX } from '../format.ts';
import { loadPicks, savePicks } from '../store.ts';
import { button, screenHead, setWaiting, ticket } from './shared.ts';
import type { Host, Screen } from './shared.ts';

export interface FriendScreen extends Screen {
  prefill(code: string): void;
  /** The server answered or refused, so the buttons work again. */
  settle(): void;
  /** The server is starting up, so the current request may take a minute. */
  waking(): void;
  /** Show a message until the next request. */
  tell(text: string): void;
}

const PENDING_MS = 8000;
/** Longer than one try to connect, because every try starts this wait again. */
const WAKING_MS = 15_000;
const KEYBOARD_HINT = 'Switch your keyboard to English to type the code.';

/** Shown on a plain file host: better a clear reason than buttons that cannot work. */
function noServer(): Child[] {
  return [
    h(
      'div',
      { class: 'stub-block' },
      h('h2', {}, 'Not on this page'),
      h('p', {}, 'Online matches run on the game server, and this page has none. Here you can play against the AI.'),
      h('p', {}, 'To play a friend, run the game server on your computer.'),
      SOURCE_URL
        ? h(
            'a',
            { class: 'licences', href: `${SOURCE_URL}#readme`, target: '_blank', rel: 'noopener', 'data-first': true },
            'How to start the server',
          )
        : null,
    ),
  ];
}

export function friendScreen(host: Host): FriendScreen {
  let pending = 0;
  /** The server may still answer, even when the wait on screen is over. */
  let asked = false;

  const nameId = uid('name');
  const name = h('input', {
    type: 'text',
    id: nameId,
    maxlength: NAME_MAX,
    autocomplete: 'off',
    spellcheck: 'false',
    on: { change: () => saveName() },
  });
  const club = createClubPicker({
    label: 'Your club',
    value: loadPicks(TEAM_IDS).team,
    detail: 'full',
    onPick: (id) => savePicks({ ...loadPicks(TEAM_IDS), team: id }),
  });

  const codeId = uid('code');
  const code = h('input', {
    type: 'text',
    id: codeId,
    class: 'code-input',
    autocomplete: 'off',
    autocapitalize: 'characters',
    spellcheck: 'false',
    placeholder: '·····',
    on: {
      // Rewriting the field while an input method still composes would double the letters.
      input: (ev) => {
        if ((ev as InputEvent).isComposing) refresh();
        else tidyCode();
      },
      compositionend: () => tidyCode(),
      keydown: (ev) => {
        // A held key would ask again after every refusal, and the server counts wrong codes.
        if (ev.key === 'Enter' && !ev.isComposing && !ev.repeat) join();
      },
    },
  });
  const joinButton = button('Join room', join, { class: 'btn btn-wide' });
  const createButton = button('Create a room', create, { class: 'btn btn-main btn-wide', first: true });
  const status = h('p', { class: 'friend-status', role: 'status' });
  let typed = '';

  /** Keep only what a code can contain. Input methods such as Telex turn some letters into others. */
  function tidyCode(): void {
    const foreign = /(?![A-Za-z])[\p{L}\p{M}]/u.test(code.value);
    const clean = cleanCode(code.value);
    if (clean !== code.value) code.value = clean;
    if (foreign) status.textContent = KEYBOARD_HINT;
    // Some browsers report the same input twice. Only a new letter shows that the hint has helped.
    else if (clean !== typed && status.textContent === KEYBOARD_HINT) status.textContent = '';
    typed = clean;
    refresh();
  }

  function saveName(): void {
    const clean = cleanName(name.value) || host.settings().playerName;
    name.value = clean;
    if (clean !== host.settings().playerName) host.updateSettings({ playerName: clean });
  }

  function refresh(): void {
    const busy = pending !== 0;
    setWaiting(createButton, busy);
    setWaiting(joinButton, busy);
    joinButton.disabled = cleanCode(code.value).length !== CODE_LENGTH;
  }

  function wait(text: string, ms = PENDING_MS): void {
    if (status.textContent !== text) status.textContent = text;
    asked = true;
    window.clearTimeout(pending);
    pending = window.setTimeout(() => {
      stopWaiting('No answer from the server. Check the connection and try again.');
    }, ms);
    refresh();
  }

  function waking(): void {
    // The answer is only expected while somebody still waits for it on this screen.
    if (pending !== 0) wait('The game server was asleep and is starting. This takes about a minute…', WAKING_MS);
  }

  function stopWaiting(text: string): void {
    window.clearTimeout(pending);
    pending = 0;
    status.textContent = text;
    refresh();
  }

  function settle(): void {
    asked = false;
    stopWaiting('');
  }

  function create(): void {
    saveName();
    wait('Opening a room…');
    host.act({ t: 'createRoom', team: club.value() });
  }

  function join(): void {
    if (pending !== 0) return;
    if (code.value.length !== CODE_LENGTH) {
      host.sound('error');
      status.textContent = `A room code has ${CODE_LENGTH} characters.`;
      code.focus();
      return;
    }
    saveName();
    wait(`Joining ${code.value}…`);
    host.act({ t: 'joinRoom', code: code.value, team: club.value() });
  }

  // An answer that comes later would open the room over whatever the player does next.
  const back = () => (asked ? host.act({ t: 'leaveRoom' }) : host.go('menu'));
  const el = h(
    'section',
    { class: 'screen', 'aria-label': 'Play a friend' },
    screenHead('Play a friend', back),
    ticket(
      [
        h(
          'div',
          { class: 'field field-name' },
          h('label', { class: 'label', for: nameId }, 'Your name'),
          name,
          h('p', { class: 'field-note' }, 'Your friend sees this name in the room.'),
        ),
        club.el,
      ],
      SERVER_URL === null ? noServer() : [
        h(
          'div',
          { class: 'stub-block' },
          h('h2', {}, 'Host'),
          h('p', {}, 'Create a room, then send your friend the code.'),
          createButton,
        ),
        h(
          'div',
          { class: 'stub-block' },
          h('h2', {}, 'Join'),
          h('label', { class: 'label', for: codeId }, 'Room code'),
          code,
          joinButton,
        ),
        status,
      ],
      'ticket-friend',
    ),
  );
  refresh();

  return {
    el,
    back,
    settle,
    waking,
    tell: stopWaiting,
    shown: () => {
      name.value = host.settings().playerName;
      club.set(loadPicks(TEAM_IDS).team);
      settle();
    },
    hidden: () => settle(),
    prefill(value) {
      code.value = cleanCode(value);
      typed = code.value;
      refresh();
      (joinButton.disabled ? code : joinButton).focus();
    },
  };
}
