import { h } from '../dom.ts';
import { button } from './shared.ts';
import type { Host, Screen } from './shared.ts';

export interface PauseScreen extends Screen {
  setOnline(online: boolean): void;
}

export function pauseScreen(host: Host): PauseScreen {
  const resume = () => host.act({ t: 'resume' });
  const title = h('h1', {});
  const text = h('p', { class: 'pause-text' });
  let online = false;
  let armed = false;

  const quit = button(
    'Quit match',
    () => {
      if (armed) {
        disarm();
        host.act({ t: 'quitMatch' });
        return;
      }
      armed = true;
      quit.textContent = online ? 'Leave and end the match?' : 'Quit for good?';
      quit.classList.add('is-armed');
    },
    { class: 'btn btn-wide' },
  );
  quit.addEventListener('blur', () => disarm());

  function disarm(): void {
    armed = false;
    quit.textContent = 'Quit match';
    quit.classList.remove('is-armed');
  }

  const el = h(
    'section',
    { class: 'screen screen-pause' },
    h(
      'div',
      { class: 'ticket ticket-pause' },
      h(
        'div',
        { class: 'ticket-body' },
        title,
        text,
        button('Resume', resume, { class: 'btn btn-main btn-wide', first: true, sound: 'back' }),
        button('Controls', () => host.go('controls'), { class: 'btn btn-wide' }),
        button('Settings', () => host.go('settings'), { class: 'btn btn-wide' }),
        quit,
      ),
    ),
  );

  return {
    el,
    back: resume,
    shown: disarm,
    setOnline(value) {
      online = value;
      title.textContent = online ? 'Still playing' : 'Paused';
      text.textContent = online
        ? 'Online matches do not pause. Play goes on behind this panel.'
        : 'The match waits for you.';
      el.setAttribute('aria-label', online ? 'Match menu' : 'Paused');
      el.classList.toggle('is-live', online);
    },
  };
}
